import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from hashlib import sha256

import pytest

from backend.storage import InvalidAction, OwnCard, SQLiteBoard

ZERO = {
    "landing": 0,
    "web_invites": 0,
    "board_opens": 0,
    "members": 0,
    "dislikes": 0,
    "demo_invited": 0,
    "demo_replays": 0,
    **{f"demo_step_{i}": 0 for i in range(1, 6)},
    "tg_bot_cards": 0,
    "tg_demo_first": 0,
    "demo_started": 0,
    "demo_finished": 0,
    "teams": 0,
    "joined": 0,
    "cards": 0,
    "likes": 0,
    "matches": 0,
    "rounds": 0,
    "first": 0,
    "repeat": 0,
    "tg_opens": 0,
    "tg_invites": 0,
    "tg_teams": 0,
    "tg_members": 0,
    "tg_demo_started": 0,
    "tg_demo_finished": 0,
    "tg_links": 0,
    "tg_subscriptions": 0,
    "tg_reminders": 0,
    "tg_sent": 0,
}


@pytest.fixture
def board(tmp_path):
    store = SQLiteBoard(tmp_path / "test.db")
    store.initialize()
    try:
        yield store
    finally:
        store.engine.dispose()


def test_daily_window_is_utc_and_totals_keep_older_events(board, monkeypatch):
    now = datetime(2026, 12, 31, 23, 59, tzinfo=UTC)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            assert tz == UTC
            return now

    monkeypatch.setattr("backend.storage.datetime", Clock)
    with pytest.raises(ValueError):
        board.record_event("teams")
    board.record_event("landing")
    now += timedelta(minutes=1)
    board.record_event("landing")
    board.record_event("demo_started")
    now += timedelta(days=29)
    board.record_event("demo_finished")

    days = [{**ZERO, "date": f"2027-01-{i:02}"} for i in range(1, 31)]
    days[0].update(landing=1, demo_started=1)
    days[-1].update(demo_finished=1)
    assert board.statistics() == {
        "days": days,
        "totals": dict(ZERO, landing=2, demo_started=1, demo_finished=1),
    }


def test_vote_changes_reopened_results_and_restart(board):
    with pytest.raises(InvalidAction):
        board.create_team("", "", "Ошибка", "Автор")
    initial, owner = board.create_team("", "a", "Маяк", "Аня")
    _, guest = board.join_team("", "b", initial.team.code, "Макс")
    card = board.add_card(owner, "Сборка").cards[0].id
    with pytest.raises(OwnCard):
        board.vote(owner, card, "like")
    for vote in ("like", "like", "dislike", "dislike", "like"):
        assert board.vote(guest, card, vote).ready
    assert board.claim_match(owner, card)
    board.add_card(guest, "Ревью")
    assert board.start_discussion(owner).ready
    expected = dict(
        ZERO,
        teams=1,
        joined=1,
        members=1,
        cards=2,
        likes=2,
        dislikes=1,
        matches=1,
        rounds=1,
        first=1,
    )
    report = board.statistics()
    assert report["totals"] == expected
    assert all(row.keys() == expected.keys() | {"date"} for row in report["days"])
    with board.transaction() as db:
        fields = db.exec_driver_sql("SELECT * FROM daily_stats LIMIT 0").keys()
        assert set(fields) == expected.keys() | {"date"}

    board.engine.dispose()
    board.initialize()
    assert board.start_discussion(owner).ready
    assert board.statistics()["totals"] == expected
    for previous in (1, 2):
        assert not board.next_round(owner, previous).cards
        card = board.add_card(owner, "Новая тема").cards[0].id
        assert board.vote(guest, card, "dislike").ready
        assert board.statistics()["totals"] == dict(
            expected,
            cards=2 + previous,
            dislikes=1 + previous,
            rounds=1 + previous,
            repeat=1,
        )


def test_skip_empty_rounds_and_count_first_real_discussion_once(board):
    _, owner = board.create_team("", "a", "Маяк", "Аня")
    state = board.next_round(owner, 1)
    guest, _ = board.join_team("", "b", state.team.code, "Макс")
    board.add_card(owner, "Сборка")
    assert board.start_discussion(owner).ready
    assert board.statistics()["totals"] == dict(
        ZERO, teams=1, joined=1, members=1, cards=1
    )

    state = board.remove_member(owner, guest.me.id)
    _, voter = board.join_team("", "c", state.team.code, "Саша")
    board.join_team("", "d", state.team.code, "Коля")
    assert not board.vote(voter, state.cards[0].id, "dislike").ready
    assert board.statistics()["totals"]["rounds"] == 0
    assert board.start_discussion(owner).ready
    assert board.state(voter).ready
    assert board.statistics()["totals"] == dict(
        ZERO, teams=1, joined=1, members=3, cards=1, dislikes=1, rounds=1, first=1
    )


def test_migration_does_not_count_existing_results(tmp_path):
    path = tmp_path / "before-stats.db"
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT);
            CREATE TABLE users (id INTEGER PRIMARY KEY, team_id INTEGER, name TEXT, name_key TEXT);
            CREATE TABLE cards (id INTEGER PRIMARY KEY, team_id INTEGER, author_id INTEGER,
                                text TEXT, created_at TEXT);
            CREATE TABLE votes (user_id INTEGER, card_id INTEGER, choice TEXT);
            CREATE TABLE sessions (digest BLOB, user_id INTEGER, expires INTEGER);
            INSERT INTO teams VALUES (1, 'Маяк');
            INSERT INTO users VALUES (1, 1, 'Аня', 'аня'), (2, 1, 'Макс', 'макс');
            INSERT INTO cards VALUES (1, 1, 1, 'Сборка', '2026-12-01');
            INSERT INTO votes VALUES (2, 1, 'like');
        """)
        db.execute(
            "INSERT INTO sessions VALUES (?, 1, 4102444800)",
            (sha256(b"owner").digest(),),
        )
    store = SQLiteBoard(path)
    try:
        store.initialize()
        store.initialize()
        assert store.state("owner").ready
        assert store.start_discussion("owner").ready
        assert store.statistics()["totals"] == ZERO
    finally:
        store.engine.dispose()


def test_telegram_migration_keeps_daily_history_and_team_flags(board):
    initial, _ = board.create_team("", "a", "Маяк", "Аня")
    board.join_team("", "b", initial.team.code, "Макс")
    board.record_event("demo_started")
    before = board.statistics()
    # Simulate the original schema, which already tracks team milestones.
    with board.transaction(write=True) as db:
        for key in ZERO:
            if key.startswith("tg_"):
                db.exec_driver_sql(f"ALTER TABLE daily_stats DROP COLUMN {key}")
    board.initialize()
    board.initialize()
    assert board.statistics() == before
    with pytest.raises(ValueError):
        board.record_event("tg_invite")
    board.record_event("tg_invite", telegram=True)
    board.record_event("demo_finished", telegram=True)
    board.join_team("", "b", initial.team.code, "Макс", telegram=True)
    assert board.statistics()["totals"] == dict(
        ZERO,
        teams=1,
        joined=1,
        members=1,
        demo_started=1,
        demo_finished=1,
        tg_opens=1,
        tg_invites=1,
        tg_demo_finished=1,
    )


def test_partial_demo_migration_does_not_invent_steps(board):
    board.record_event("demo_started")
    board.record_event("demo_finished")
    with board.transaction(write=True) as db:
        for column in (
            "demo_step_1",
            "web_invites",
            "tg_bot_cards",
            "members",
            "dislikes",
        ):
            db.exec_driver_sql(f"ALTER TABLE daily_stats DROP COLUMN {column}")
    board.initialize()
    board.initialize()
    assert board.statistics()["totals"] == dict(ZERO, demo_started=1, demo_finished=1)
    board.record_event("demo_step_1")
    assert board.statistics()["totals"]["demo_step_1"] == 1
