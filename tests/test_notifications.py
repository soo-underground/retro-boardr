import asyncio
import json
from threading import Event
from unittest.mock import Mock

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.exc import SQLAlchemyError

from backend import bot_api, notifications, storage

BOT = "example_bot"


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def offline_only(*args, **kwargs):
        pytest.fail("Unexpected network request")

    monkeypatch.setattr(bot_api, "HTTPSConnection", offline_only)


@pytest.fixture
def board(tmp_path):
    store = storage.SQLiteBoard(tmp_path / "test.db", telegram_bot=BOT)
    store.initialize()
    try:
        yield store
    finally:
        store.engine.dispose()


def subscribe(board, state, chat, enabled=True):
    with board.transaction(write=True) as db:
        db.execute(
            insert(storage.telegram_profiles).values(
                team_id=state.team.id,
                user_id=state.me.id,
                telegram_id=chat,
                enabled=enabled,
            )
        )


@pytest.fixture
def team(board):
    first, owner = board.create_team("", "a", "Маяк", "Автор")
    second, guest = board.join_team("", "b", first.team.code, "Коллега")
    subscribe(board, first, 101)
    subscribe(board, second, 102)
    return owner, guest


@pytest.fixture
def drain(board, monkeypatch):
    now = 1000
    sent = []
    monkeypatch.setattr(notifications, "time", lambda: now)
    monkeypatch.setattr(
        notifications, "_send", lambda token, bot, message: sent.append(message)
    )

    def collect(seconds=0):
        nonlocal now
        now += seconds
        sent.clear()
        while notifications.dispatch_one(board, "", BOT):
            pass
        return sent.copy()

    return collect


def test_card_bursts_count_only_pending_cards_for_opted_in_teammates(
    board, team, drain
):
    owner, guest = team
    state = board.state(owner)
    third, _ = board.join_team("", "c", state.team.code, "Третий")
    subscribe(board, third, 103, enabled=False)
    another, _ = board.create_team("", "d", "Другая", "Ещё участник")
    subscribe(board, another, 104)
    first = board.add_card(owner, "Скрытый текст").cards[0].id
    assert drain(20) == []
    board.add_card(owner, "Другая тема")
    board.vote(guest, first, "dislike")
    assert drain(9) == []
    board.engine.dispose()
    board.initialize()
    (message,) = drain(1)
    assert (message.chat_id, message.team_id) == (102, state.team.id)
    assert "1 карточку" in message.text and "Скрытый" not in message.text
    newest = board.add_card(owner, "Оценена").cards[-1].id
    board.vote(guest, newest, "dislike")
    assert drain(60) == []  # An older pending vote alone is not a new card.


def test_match_is_private_once_and_independent_of_browser_claim(board, team, drain):
    owner, guest = team
    board.join_team("", "c", board.state(owner).team.code, "Третий")
    card = board.add_card(owner, "Скрытый текст").cards[0].id
    board.vote(guest, card, "like")
    assert board.claim_match(owner, card)
    (message,) = drain(30)
    assert (
        message.chat_id == 101
        and message.text == "У вас мэтч! Вашу карточку поддержали."
    )
    assert all(value not in message.text for value in ("Коллега", "Скрытый", "Автор"))
    for choice in ("like", "dislike", "like"):
        board.vote(guest, card, choice)
    withdrawn = board.add_card(owner, "Ещё тема").cards[-1].id
    board.vote(guest, withdrawn, "like")
    board.vote(guest, withdrawn, "dislike")
    assert drain(30) == []


def test_correction_is_silent_and_keeps_pending_match(board, team, drain):
    owner, guest = team
    board.join_team("", "c", board.state(owner).team.code, "Третий")
    card = board.add_card(owner, "Тема").cards[0].id
    board.vote(guest, card, "like")
    before = board.statistics()
    assert drain(20) == []
    board.edit_card(owner, card, "Обновление", "Тема")
    assert board.statistics() == before
    (message,) = drain(10)
    assert message.text == "У вас мэтч! Вашу карточку поддержали."
    board.edit_card(owner, card, "Итог", "Обновление")
    assert drain(60) == []


def test_match_digest_counts_supported_cards_from_the_first_like(board, team, drain):
    owner, guest = team
    _, third = board.join_team("", "c", board.state(owner).team.code, "Третий")
    cards = [board.add_card(owner, f"Тема {i}").cards[-1].id for i in range(5)]
    board.vote(guest, cards[0], "like")
    assert drain(20) == []
    board.vote(third, cards[0], "like")
    for card in cards[1:-1]:
        board.vote(guest, card, "like")
    board.vote(guest, cards[1], "dislike")
    assert drain(9) == []
    board.vote(guest, cards[-1], "like")
    board.engine.dispose()
    board.initialize()
    (message,) = drain(1)
    assert message == notifications.Message(
        101, board.state(owner).team.id, "У вас 4 мэтча!"
    )
    assert drain(60) == []
    assert board.statistics()["totals"]["tg_sent"] == 1


def test_match_digests_are_separate_per_author_and_team(board, team, drain):
    owner, guest = team
    first = board.state(owner).team
    board.join_team("", "c", first.code, "Третий")
    other, author = board.create_team("", "d", "Другая", "Автор")
    subscribe(board, other, 101)
    _, voter = board.join_team("", "e", other.team.code, "Коллега")
    board.join_team("", "f", other.team.code, "Третий")
    for writer, reader, count in [
        (owner, guest, 2),
        (guest, owner, 5),
        (author, voter, 11),
    ]:
        for i in range(count):
            card = board.add_card(writer, f"Тема {i}").cards[-1].id
            board.vote(reader, card, "like")
    assert sorted(drain(30)) == [
        notifications.Message(101, first.id, "У вас 2 мэтча!"),
        notifications.Message(101, other.team.id, "У вас 11 мэтчей!"),
        notifications.Message(102, first.id, "У вас 5 мэтчей!"),
    ]


def test_late_worker_keeps_match_windows_and_former_members_likes(
    board, team, drain, monkeypatch
):
    owner, guest = team
    board.join_team("", "c", board.state(owner).team.code, "Третий")
    cards = [board.add_card(owner, f"Тема {i}").cards[-1].id for i in range(3)]
    board.vote(guest, cards[0], "like")
    later = notifications.time() + 31
    with monkeypatch.context() as patch:
        patch.setattr(notifications, "time", lambda: later)
        for card in cards[1:]:
            board.vote(guest, card, "like")
        board.remove_member(owner, board.state(guest).me.id)
    assert [m.text for m in drain(61)] == [
        "У вас мэтч! Вашу карточку поддержали.",
        "У вас 2 мэтча!",
    ]


def test_match_retry_rechecks_likes_and_preserves_a_new_inflight_match(
    board, team, drain, monkeypatch
):
    owner, guest = team
    board.join_team("", "c", board.state(owner).team.code, "Третий")
    first, second, later = [
        board.add_card(owner, f"Тема {i}").cards[-1].id for i in range(3)
    ]
    board.vote(guest, first, "like")
    board.vote(guest, second, "like")
    board.vote(guest, later, "dislike")

    def throttled(token, bot, message):
        assert message.text == "У вас 2 мэтча!"
        board.vote(guest, later, "like")
        return 20

    with monkeypatch.context() as patch:
        patch.setattr(notifications, "_send", throttled)
        drain(30)
    assert board.statistics()["totals"]["tg_sent"] == 0
    board.vote(guest, second, "dislike")
    assert drain(19) == []
    (retry,) = drain(1)
    assert retry.text == "У вас мэтч! Вашу карточку поддержали."
    assert drain(9) == []
    (new,) = drain(1)
    assert new == retry
    assert drain(60) == []
    assert board.statistics()["totals"]["tg_sent"] == 2


def test_disabling_notifications_cancels_match_digest(board, team, drain):
    owner, guest = team
    state = board.state(owner)
    board.join_team("", "c", state.team.code, "Третий")
    for i in range(2):
        card = board.add_card(owner, f"Тема {i}").cards[-1].id
        board.vote(guest, card, "like")
    with board.transaction(write=True) as db:
        db.execute(
            update(storage.telegram_profiles)
            .where(storage.telegram_profiles.c.user_id == state.me.id)
            .values(enabled=False)
        )
    assert drain(30) == []
    assert board.statistics()["totals"]["tg_sent"] == 0


def test_results_follow_latest_decision_and_coalesce_changes(board, team, drain):
    owner, guest = team
    card = board.add_card(owner, "Проблема").cards[0].id
    board.vote(guest, card, "like")
    board.vote(guest, card, "dislike")
    messages = drain()
    assert {m.chat_id for m in messages} == {101, 102}
    assert all("Созвон можно пропустить" in m.text for m in messages)
    for choice in ("dislike", "like", "dislike"):
        board.vote(guest, card, choice)
    assert drain(15) == []
    board.vote(guest, card, "like")
    assert drain(14) == []
    messages = drain(1)
    assert len(messages) == 3
    assert sum(m.chat_id == 101 and "мэтч" in m.text for m in messages) == 1
    assert sum("обсуждения" in m.text and "1 проблема" in m.text for m in messages) == 2
    assert drain(30) == []


def test_results_include_only_supported_topics_for_discussion(board, team, drain):
    owner, guest = team
    for category in ("problem", "idea", "good", "idea", "problem"):
        board.add_card(owner, "Пример", category=category)
    cards = board.state(guest).cards
    for card in cards[:-1]:
        board.vote(guest, card.id, "like")
    board.vote(guest, cards[-1].id, "dislike")
    results = [m.text for m in drain() if "Итоги" in m.text]
    assert len(results) == 2
    assert all("1 проблема и 2 идеи" in text for text in results)


def test_reopening_cancels_stale_results_and_early_discussion_never_skips(
    board, team, drain
):
    owner, guest = team
    card = board.add_card(owner, "Удача", category="good").cards[0].id
    board.vote(guest, card, "dislike")
    board.add_card(guest, "Другая тема")
    assert drain() == []
    board.start_discussion(owner)
    board.start_discussion(owner)
    messages = drain(30)
    assert len(messages) == 2
    assert all("досрочно" in m.text and "пропустить" not in m.text for m in messages)


def test_reminders_check_votes_and_survive_restart_with_cooldown(board, team, drain):
    owner, guest = team
    third, voter = board.join_team("", "c", board.state(owner).team.code, "Третий")
    subscribe(board, third, 103)
    card = board.add_card(owner, "Тема").cards[0].id
    other = board.add_card(guest, "Ещё тема").cards[1].id

    def remind():
        state = board.state(owner)
        with board.transaction(write=True) as db:
            return notifications.remind(db, state)

    assert remind() == 2
    board.vote(guest, card, "dislike")
    board.engine.dispose()
    board.initialize()
    (message,) = drain(1)
    assert message.chat_id == 103 and "2 карточки" in message.text
    with pytest.raises(notifications.Cooldown) as error:
        remind()
    assert error.value.seconds == 599
    board.vote(voter, other, "dislike")
    assert all(m.chat_id == 101 for m in drain(599))
    assert remind() == 1
    board.start_discussion(owner)
    assert remind() == 0
    messages = drain()
    assert len(messages) == 3 and all("досрочно" in m.text for m in messages)


def test_next_round_removal_and_unsubscribe_purge_queued_jobs(board, team, drain):
    owner, guest = team
    guest_id = board.state(guest).me.id
    card = board.add_card(owner, "Тема").cards[0].id
    board.vote(guest, card, "like")
    board.next_round(owner, 1)
    board.remove_member(owner, guest_id)
    (message,) = drain(30)
    assert message.chat_id == 101 and "раунд 2" in message.text
    owner_id = board.next_round(owner, 2).me.id
    with board.transaction(write=True) as db:
        notifications.unsubscribe(db, owner_id)
        assert db.execute(select(notifications.outbox)).first() is None
    assert drain() == []


def test_delivery_rechecks_consent_and_handles_temporary_errors(
    board, team, drain, monkeypatch
):
    owner, _ = team
    board.add_card(owner, "Тема")
    send = Mock(side_effect=[TimeoutError(), 30, None])
    monkeypatch.setattr(notifications, "_send", send)
    drain(30)
    drain(4)
    assert send.call_count == 1
    drain(1)
    assert send.call_count == 2
    with board.transaction(write=True) as db:
        db.execute(update(storage.telegram_profiles).values(enabled=False))
    drain(30)
    assert send.call_count == 2
    assert board.statistics()["totals"]["tg_sent"] == 0


def test_sending_does_not_lock_board_or_lose_the_next_batch(
    board, team, drain, monkeypatch
):
    owner, _ = team
    board.add_card(owner, "Сначала")
    calls = []

    def send(token, bot, message):
        calls.append(message)
        if len(calls) == 1:
            board.add_card(owner, "Затем")

    monkeypatch.setattr(notifications, "_send", send)
    drain(30)
    drain(30)
    assert len(calls) == 2 and "2" in calls[1].text
    assert board.statistics()["totals"]["tg_sent"] == 2


@pytest.mark.parametrize(
    "status,expected", [(200, None), (307, None), (403, None), (429, 17), (503, 5)]
)
def test_send_uses_fixed_https_origin_and_team_link_without_secrets(
    monkeypatch, status, expected
):
    connection = Mock()
    monkeypatch.setattr(bot_api, "HTTPSConnection", connection)
    http = connection.return_value
    response = http.getresponse.return_value
    response.status = status
    response.read.return_value = b'{"parameters": {"retry_after": 17}}'
    message = notifications.Message(123, 27, "Итоги готовы")
    if status in (307, 403):
        with pytest.raises(bot_api.Rejected) as rejected:
            notifications._send("fake", BOT, message)
        assert rejected.value.status == status
    else:
        assert notifications._send("fake", BOT, message) == expected
    connection.assert_called_once_with("api.telegram.org", timeout=5)
    http.request.assert_called_once()
    method, path, body, _ = http.request.call_args.args
    assert (method, path) == ("POST", "/botfake/sendMessage")
    payload = json.loads(body)
    assert (payload["chat_id"], payload["text"]) == (123, message.text)
    button = payload["reply_markup"]["inline_keyboard"][0][0]
    assert button["url"] == f"https://t.me/{BOT}?startapp=team_27"
    http.close.assert_called_once()


def test_pending_digest_and_reminder_are_one_notification(board, team, drain):
    owner, _ = team

    def remind():
        state = board.state(owner)
        with board.transaction(write=True) as db:
            return notifications.remind(db, state)

    board.add_card(owner, "Сначала")
    assert len(drain(30)) == 1
    assert remind() == 0  # The subscriber has just received the same count.
    drain(60)
    assert remind() == 1
    board.add_card(owner, "До доставки")
    (message,) = drain()
    assert "Команда" in message.text and "2 карточки" in message.text
    board.add_card(owner, "После доставки")
    assert drain(59) == []
    (message,) = drain(1)
    assert "3 карточки" in message.text


@pytest.mark.parametrize("status", [400, 403])
def test_permanent_rejections_do_not_retry(board, team, drain, monkeypatch, status):
    owner, guest = team
    board.add_card(owner, "Тема")
    send = Mock(side_effect=bot_api.Rejected(status))
    monkeypatch.setattr(notifications, "_send", send)
    drain(30)
    drain(600)
    assert send.call_count == 1
    assert board.statistics()["totals"]["tg_sent"] == 0
    assert board.state(guest).telegram.enabled == (status != 403)
    assert board.state(owner).telegram.enabled


@pytest.mark.parametrize("new_id", [102, 202])
def test_late_rejection_does_not_affect_renewed_consent(
    board, team, drain, monkeypatch, new_id
):
    owner, guest = team
    guest_id = board.state(guest).me.id
    board.add_card(owner, "Сначала")

    def reject(*args):
        with board.transaction(write=True) as db:
            notifications.unsubscribe(db, guest_id)
            db.execute(
                update(storage.telegram_profiles)
                .where(storage.telegram_profiles.c.user_id == guest_id)
                .values(telegram_id=new_id, enabled=True)
            )
        board.add_card(owner, "После переподключения")
        raise bot_api.Rejected(403)

    with monkeypatch.context() as patch:
        patch.setattr(notifications, "_send", reject)
        drain(30)
    assert board.state(guest).telegram.enabled
    (message,) = drain(30)
    assert message.chat_id == new_id


def test_reenabling_bot_skips_old_jobs_and_results(board, team, drain):
    owner, guest = team
    card = board.add_card(owner, "Тема").cards[0].id
    board.vote(guest, card, "dislike")
    board.engine.dispose()
    disabled = storage.SQLiteBoard(board.engine.url.database)
    try:
        disabled.initialize()
    finally:
        disabled.engine.dispose()
    board.initialize()
    board.vote(guest, card, "dislike")
    assert drain(30) == []


def test_notification_and_board_write_roll_back_together(
    board, team, drain, monkeypatch
):
    owner, _ = team
    enqueue = notifications.after_write

    def fail(*args, **kwargs):
        enqueue(*args, **kwargs)
        raise RuntimeError("abort")

    monkeypatch.setattr(notifications, "after_write", fail)
    with pytest.raises(RuntimeError, match="abort"):
        board.add_card(owner, "Отмена")
    assert not board.state(owner).cards
    assert drain(30) == []


def test_worker_never_logs_exception_with_request_path(monkeypatch, caplog):
    def dispatch(*args):
        raise SQLAlchemyError("sensitive path")

    async def stop(_):
        raise asyncio.CancelledError

    monkeypatch.setattr(notifications, "dispatch_one", dispatch)
    monkeypatch.setattr(asyncio, "sleep", stop)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(notifications.run(None, "", BOT))
    assert "sensitive path" not in caplog.text


def test_shutdown_waits_for_inflight_delivery_before_closing_sqlite(
    board, team, drain, monkeypatch
):
    owner, _ = team
    board.add_card(owner, "Тема")
    monkeypatch.setattr(notifications, "time", lambda: 1030)

    async def cancel_during_send():
        loop = asyncio.get_running_loop()
        started = asyncio.Event()
        release = Event()

        def send(*args):
            loop.call_soon_threadsafe(started.set)
            assert release.wait(timeout=3)

        monkeypatch.setattr(notifications, "_send", send)
        worker = asyncio.create_task(notifications.run(board, "", BOT))
        await asyncio.wait_for(started.wait(), timeout=3)
        worker.cancel()
        loop.call_soon(release.set)
        with pytest.raises(asyncio.CancelledError):
            await worker
        with board.transaction() as db:
            assert db.execute(select(notifications.outbox)).first() is None

    asyncio.run(cancel_during_send())
