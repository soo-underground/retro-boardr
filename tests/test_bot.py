import asyncio
import json
from unittest.mock import AsyncMock, Mock

import pytest

from backend import bot, bot_api, storage

BOT = "example_bot"
TOKEN = "fake-bot-token"


def update(number, text="/start", *, chat="private", is_bot=False, date=1000):
    return {
        "update_id": number,
        "message": {
            "message_id": number,
            "date": date,
            "chat": {"type": chat, "id": 123},
            "from": {"id": 123, "is_bot": is_bot, "first_name": "Искра"},
            "text": text,
        },
    }


def response(result, status=200):
    body = {"ok": True, "result": result} if status == 200 else result
    reply = Mock(status=status)
    reply.read.return_value = json.dumps(body).encode()
    return reply


@pytest.fixture
def run_bot(monkeypatch, caplog):
    connection = Mock()
    http = connection.return_value
    monkeypatch.setattr(bot_api, "HTTPSConnection", connection)
    monkeypatch.setattr(bot, "time", lambda: 1000)
    monkeypatch.setattr(asyncio, "sleep", AsyncMock())
    caplog.set_level("DEBUG", logger="uvicorn.bot")

    def run(*replies, store=None, on_change=None):
        http.getresponse.side_effect = [*replies, asyncio.CancelledError()]
        with pytest.raises(asyncio.CancelledError):
            asyncio.run(bot.run(TOKEN, BOT, store, on_change))
        assert TOKEN not in caplog.text
        assert "private_payload" not in caplog.text
        calls = []
        for request in http.request.call_args_list:
            method, path, body, *_ = request.args
            assert method == "POST"
            assert path.startswith(f"/bot{TOKEN}/")
            calls.append((path.split("/")[-1], json.loads(body)))
        return calls

    return run


def test_private_start_opens_mini_app_and_demo_without_echoing_payload(run_bot, caplog):
    calls = run_bot(
        response([update(10), update(11, f"/start@{BOT} private_payload")]),
        response({"message_id": 20}),
        response({"message_id": 21}),
    )
    assert [name for name, _ in calls] == [
        "getUpdates",
        "sendMessage",
        "sendMessage",
        "getUpdates",
    ]
    poll, first, second, next_poll = [body for _, body in calls]
    assert poll["offset"] == 0 and next_poll["offset"] == 12
    assert poll["allowed_updates"] == ["message"]
    assert poll["limit"] == 10 and poll["timeout"] > 0
    assert first == second
    assert first["chat_id"] == 123
    assert "Ретро уже идёт. А созвон точно нужен?" in first["text"]
    assert "войти по коду" in first["text"]
    assert caplog.text.count("Telegram polling connected") == 1
    assert "private_payload" not in json.dumps(first)
    assert "Искра" not in json.dumps(first, ensure_ascii=False)
    start = f"https://t.me/{BOT}?startapp"
    assert first["reply_markup"]["inline_keyboard"] == [
        [{"text": "Открыть retro-boardr", "url": start}],
        [{"text": "Попробовать одному", "url": start + "=demo"}],
    ]


def test_only_new_private_commands_receive_a_reply(run_bot):
    mismatched = update(0)
    mismatched["message"]["from"]["id"] = 456
    ignored = [
        mismatched,
        update(1, chat="group"),
        update(2, is_bot=True),
        update(3, "/start@other_bot"),
        update(4, "/starter"),
        update(5, "/help"),
        update(6, date=999),
        {"update_id": 7, "edited_message": update(7)["message"]},
    ]
    calls = run_bot(
        response(ignored),
        response([update(8, "/start private_payload")]),
        response({"message_id": 9}),
        response([update(8), update(9, "Привет")]),
    )
    offsets = [body["offset"] for name, body in calls if name == "getUpdates"]
    assert offsets == [0, 8, 9, 10]
    assert [i for i, (name, _) in enumerate(calls) if name == "sendMessage"] == [2]
    assert "private_payload" not in json.dumps(calls)


def test_poll_recovers_after_timeout_and_rate_limit_without_logging_token(run_bot):
    calls = run_bot(
        response([update(10, "/help")]),
        TimeoutError(f"/bot{TOKEN}/getUpdates"),
        response(
            {"ok": False, "error_code": 429, "parameters": {"retry_after": 17}}, 429
        ),
        response([update(11)]),
        response({"message_id": 12}),
    )
    offsets = [body["offset"] for name, body in calls if name == "getUpdates"]
    assert offsets == [0, 11, 11, 11, 12]
    assert [name for name, _ in calls].count("sendMessage") == 1
    assert any(call.args[0] >= 17 for call in asyncio.sleep.await_args_list)


def test_conflict_never_resets_webhook_and_bad_results_do_not_consume_updates(
    run_bot, caplog
):
    calls = run_bot(
        response({"ok": False, "description": TOKEN}, 409),
        response({"unexpected": TOKEN}),
        response([update(1)]),
        response({"ok": False}, 403),
        response([update(2)]),
        response({"message_id": 3}),
    )
    assert {name for name, _ in calls} == {"getUpdates", "sendMessage"}
    offsets = [body["offset"] for name, body in calls if name == "getUpdates"]
    assert offsets == [0, 0, 0, 2, 3]
    assert "409" in caplog.text


def test_send_honors_rate_limit_and_does_not_repeat_on_lost_response(run_bot):
    calls = run_bot(
        response([update(1), update(2)]),
        response({"parameters": {"retry_after": 7}}, 429),
        response({"message_id": 1}),
        TimeoutError(f"/bot{TOKEN}/sendMessage"),
    )
    assert [name for name, _ in calls].count("sendMessage") == 3
    assert calls[-1][1]["offset"] == 3
    asyncio.sleep.assert_awaited_once_with(7)


def callback(number, data, *, chat="private", sender=123, date=1000):
    return {
        "update_id": number,
        "callback_query": {
            "id": f"tap{number}",
            "from": {"id": sender, "is_bot": False},
            "message": {"chat": {"type": chat, "id": 123}, "date": date},
            "data": data,
        },
    }


@pytest.mark.parametrize("category", ["good", "problem", "idea"])
def test_welcome_card_button_creates_once_and_notifies_board(
    run_bot, monkeypatch, category
):
    store = storage.SQLiteBoard(":memory:", telegram_bot=BOT)
    store.initialize()
    state, owner = store.create_team("", "a", "Маяк", "Автор", telegram_id=123)
    changed = AsyncMock()
    monkeypatch.setattr(bot, "secrets", Mock(token_urlsafe=lambda size: "draft"))
    tap = f"card:draft:{category}"
    calls = run_bot(
        response(
            [
                update(1),
                callback(2, "card:new", date=900),  # greeting sent before a restart
                update(3, "  private_payload  "),
                callback(4, tap),
                callback(4, tap),
                callback(5, tap),
            ]
        ),
        response({}),
        response(True),
        response({}),
        response({}),
        response(True),
        response({}),
        response(True),
        store=store,
        on_change=changed,
    )
    assert calls[0][1]["allowed_updates"] == ["message", "callback_query"]
    assert calls[-1][1]["offset"] == 6
    welcome, prompt, select, saved = [
        body for name, body in calls if name == "sendMessage"
    ]
    assert welcome["reply_markup"]["inline_keyboard"][-1] == [
        {"text": "Создать карточку", "callback_data": "card:new"}
    ]
    assert "Маяк" in prompt["text"] and "500" in prompt["text"]
    assert [
        row[0]["callback_data"] for row in select["reply_markup"]["inline_keyboard"]
    ] == [f"card:draft:{action}" for action in ("good", "problem", "idea", "cancel")]
    assert "добавлена" in saved["text"]
    assert "private_payload" not in json.dumps(calls)
    assert state.team.code not in json.dumps(calls)
    answers = [body for name, body in calls if name == "answerCallbackQuery"]
    assert answers[:2] == [{"callback_query_id": "tap2"}, {"callback_query_id": "tap4"}]
    assert "устарела" in answers[2]["text"]
    changed.assert_awaited_once_with(state.team.id)
    (card,) = store.state(owner).cards
    assert (card.authorId, card.category, card.text) == (
        state.me.id,
        category,
        "private_payload",
    )
    assert store.statistics()["totals"]["tg_bot_cards"] == 1
    store.engine.dispose()


@pytest.fixture
def dialog(monkeypatch):
    sender = Mock()
    answers = Mock()
    monkeypatch.setattr(bot_api, "send_message", sender)
    monkeypatch.setattr(bot_api, "answer_callback", answers)
    monkeypatch.setattr(bot, "time", lambda: 1000)
    store = Mock()
    store.bot_target.return_value = storage.BotTarget(7, 9, 2, "Маяк")
    store.limits.cards_per_minute = 1
    dialogs = bot.Dialogs(TOKEN, BOT, store, AsyncMock())

    def send(item):
        asyncio.run(dialogs.handle(item if isinstance(item, dict) else update(1, item)))

    return dialogs, send, sender, answers


@pytest.mark.parametrize("multiple", [True, False])
def test_card_requires_exactly_one_linked_profile(dialog, multiple):
    dialogs, send, sender, _ = dialog
    if multiple:
        dialogs.store.bot_target.side_effect = storage.InvalidAction
    else:
        dialogs.store.bot_target.return_value = None
    send(f"/card@{BOT}")
    send("No automatic publication")
    send(callback(3, "card:bogus:good"))
    assert not dialogs.drafts
    dialogs.store.add_bot_card.assert_not_called()
    assert sender.call_count == 1
    message, buttons = sender.call_args.args[2:]
    assert ("несколько команд" if multiple else "привяжите профиль") in message
    assert buttons == [dialogs.open]


def test_only_draft_owner_can_categorize_current_text_in_private(dialog):
    dialogs, send, sender, answers = dialog
    send(update(1, "/card", chat="group"))
    send(update(2, "/card", is_bot=True))
    send(update(3, "/card", date=999))
    send("Unsolicited text")
    sender.assert_not_called()
    send("/card")
    for value in ("   ", "a\x00b", "я" * 501):
        send(value)
        assert dialogs.drafts[123].text is None
        assert "500" in sender.call_args.args[2]
    send("  " + "я" * 500 + "  ")
    tap = sender.call_args.args[3][0]["callback_data"]
    send("Other text")
    assert dialogs.drafts[123].text == "я" * 500
    send(callback(4, tap, sender=456))
    send(callback(5, tap, chat="group"))
    send(callback(6, tap, date=999))
    send(callback(7, tap + "extra"))
    assert answers.call_count == 4
    send("/cancel")
    send("/card")
    send("Another draft")
    send(callback(8, tap))
    assert dialogs.drafts[123].text == "Another draft"
    send(callback(9, dialogs.drafts[123].button("cancel", "Отменить")["callback_data"]))
    assert not dialogs.drafts
    dialogs.store.add_bot_card.assert_not_called()


def test_expiration_capacity_and_submission_limit(dialog, monkeypatch):
    dialogs, send, sender, _ = dialog
    now = 0
    monkeypatch.setattr(bot, "monotonic", lambda: now)
    monkeypatch.setattr(bot, "MAX_DRAFTS", 1)

    def prepare():
        send("/card")
        send("Карточка")
        return sender.call_args.args[-1][1]["callback_data"]

    old = prepare()
    other = update(2, "/card")
    other["message"]["chat"]["id"] = other["message"]["from"]["id"] = 456
    send(other)
    assert list(dialogs.drafts) == [123]
    now += bot.DRAFT_TTL
    send(callback(3, old))
    assert not dialogs.drafts
    dialogs.store.add_bot_card.assert_not_called()
    send(callback(4, prepare()))
    second = prepare()
    send(callback(5, second))
    assert "через минуту" in sender.call_args.args[2]
    assert dialogs.store.add_bot_card.call_count == 1
    now += 60
    send(callback(6, second))
    assert dialogs.store.add_bot_card.call_count == 2


@pytest.mark.parametrize(
    "error, hint",
    [
        (storage.Forbidden(), "изменились"),
        (storage.RoundChanged(), "изменились"),
        (storage.InvalidAction(), "несколько команд"),
        (storage.CapacityReached("Лимит карточек"), "Лимит карточек"),
    ],
)
def test_failed_save_discards_draft_and_never_notifies(dialog, error, hint):
    dialogs, send, sender, _ = dialog
    dialogs.store.add_bot_card.side_effect = error
    send("/card")
    send("private_payload")
    tap = sender.call_args.args[-1][0]["callback_data"]
    send(callback(2, tap))
    send(callback(3, tap))
    dialogs.store.add_bot_card.assert_called_once()
    dialogs.on_change.assert_not_called()
    assert hint in sender.call_args.args[2]
    assert not dialogs.drafts


def test_lost_confirmation_and_telegram_error_never_repeat_save(dialog, caplog):
    dialogs, send, sender, answers = dialog
    send("/card")
    send("private_payload")
    tap = sender.call_args.args[-1][0]["callback_data"]
    answers.side_effect = bot_api.Rejected(400)
    sender.side_effect = TimeoutError(f"{TOKEN}: private_payload")
    send(callback(2, tap))
    send(callback(3, tap))
    dialogs.store.add_bot_card.assert_called_once()
    dialogs.on_change.assert_awaited_once_with(9)
    assert TOKEN not in caplog.text
    assert "private_payload" not in caplog.text
