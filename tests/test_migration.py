import sqlite3
from contextlib import closing
from hashlib import sha256
from time import time

import pytest

from backend.domain import State
from backend.storage import InvalidAction, NameTaken, SQLiteBoard, UnknownCard


def test_existing_teams_keep_completed_decks_and_invites_on_upgrade(tmp_path):
    board = SQLiteBoard(tmp_path / "previous.db")
    try:
        board.initialize()
        team, owner = board.create_team("", "a", "Маяк", "Аня")
        code = team.team.code
        _, first = board.join_team("", "b", code, "Макс")
        _, second = board.join_team("", "c", code, "Саша")
        card = board.add_card(owner, "Сборка").cards[0]
        board.vote(first, card.id, "dislike")
        before = [board.state(t) for t in (owner, first, second)]
        with board.transaction(write=True) as db:
            db.exec_driver_sql("ALTER TABLE users DROP COLUMN initial_deck_done")
        board.engine.dispose()
        board.initialize()
        assert [board.state(t) for t in (owner, first, second)] == before
        assert board.state(first).initialDeckDone
        assert not board.state(second).initialDeckDone
        board.vote(second, card.id, "like")
        assert board.state(owner).initialDeckDone
        board.add_card(second, "Выделить время", category="idea")
        board.add_card(second, "Успели", category="good")
        board.engine.dispose()
        board.initialize()
        assert board.state(first).initialDeckDone
        assert board.state(owner).initialDeckDone
        newcomer, _ = board.join_team("", "d", code, "Света")
        assert not newcomer.initialDeckDone
        assert len(newcomer.cards) == 3
    finally:
        board.engine.dispose()


def test_upgrade_previous_schema_keeps_existing_votes_and_statistics(tmp_path):
    board = SQLiteBoard(tmp_path / "before-categories.db")
    try:
        board.initialize()
        created, owner = board.create_team("", "a", "Маяк", "Аня")
        _, guest = board.join_team("", "b", created.team.code, "Макс")
        issue = board.add_card(owner, "Сборка").cards[0]
        before = board.vote(guest, issue.id, "like")
        stats = board.statistics()
        # Reproduce the last release, with team statistics but no categories.
        with board.transaction(write=True) as db:
            db.exec_driver_sql("ALTER TABLE cards DROP COLUMN category")
        board.engine.dispose()
        board.initialize()
        assert board.state(guest) == before
        assert board.state(owner).pendingMatchIds == [issue.id]
        assert board.statistics() == stats
        idea = board.add_card(guest, "Упростить сборку", category="idea").cards[-1]
        board.vote(owner, idea.id, "like")
        saved = board.state(guest)
        assert [c.category for c in saved.cards] == ["problem", "idea"]
        assert [c.authorId for c in saved.cards] == [created.me.id, saved.me.id]
        board.engine.dispose()
        board.initialize()
        assert board.state(guest) == saved
    finally:
        board.engine.dispose()


@pytest.mark.parametrize("with_matches", [False, True])
def test_legacy_board_survives_migration_and_restart(tmp_path, with_matches):
    path = tmp_path / "legacy.db"
    # Keep this fixture independent of the current SQLAlchemy schema.
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT);
            CREATE TABLE users (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams,
                name TEXT, name_key TEXT, UNIQUE(team_id, name_key));
            CREATE TABLE sessions (digest BLOB PRIMARY KEY, user_id INTEGER REFERENCES users,
                expires INTEGER);
            CREATE TABLE cards (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams,
                author_id INTEGER REFERENCES users, text TEXT, created_at TEXT);
            CREATE TABLE votes (user_id INTEGER REFERENCES users, card_id INTEGER REFERENCES cards,
                choice TEXT, PRIMARY KEY(user_id, card_id));
            INSERT INTO teams VALUES (1, 'Маяк');
            INSERT INTO users VALUES (7, 1, 'Аня', 'аня'), (9, 1, 'Макс', 'макс');
            INSERT INTO cards VALUES (11, 1, 7, 'Сборка', '2026-12-24'),
                                     (12, 1, 9, 'Доступы', '2026-12-25');
            INSERT INTO votes VALUES (9, 11, 'like'), (7, 12, 'dislike');
        """)
        if with_matches:
            db.executescript("""
                CREATE TABLE card_matches (card_id INTEGER PRIMARY KEY REFERENCES cards,
                    claimed BOOLEAN);
                INSERT INTO card_matches VALUES (11, 0);
            """)
        now = int(time())
        db.executemany(
            "INSERT INTO sessions VALUES (?, ?, ?)",
            [
                (sha256(b"valid").digest(), 7, now + 3600),
                (sha256(b"expired").digest(), 9, now - 3600),
            ],
        )

    board = SQLiteBoard(path)
    board.initialize()
    assert board.state("expired", "outsider") == State()
    saved = board.state("valid", "original")
    assert saved.team.name == "Маяк" and saved.team.ownerId == saved.me.id == 7
    assert saved.team.round == 1
    assert saved.ready
    assert saved.meetingNeeded is True
    assert [card.category for card in saved.cards] == ["problem", "problem"]
    assert [(c.id, c.authorId, c.text, c.vote, c.likes) for c in saved.cards] == [
        (11, 7, "Сборка", None, 1),
        (12, 9, "Доступы", "dislike", 0),
    ]
    assert saved.pendingMatchIds == ([11] if with_matches else [])
    board.engine.dispose()

    reopened = SQLiteBoard(path)
    reopened.initialize()
    assert reopened.state("valid", "original") == saved
    reopened.logout("valid")
    for name in ("Аня", "Макс"):
        with pytest.raises(NameTaken):
            reopened.join_team("", "outsider", saved.team.code, name)
    restored, token = reopened.join_team("", "original", saved.team.code, "Аня")
    assert restored == saved
    assert all("problemId" not in c.model_dump() for c in restored.cards)
    linked = reopened.add_card(
        token, "Кешировать сборку", category="idea", problem_id=11
    )
    assert linked.cards[-1].problemId == 11 and not linked.ready
    reopened.engine.dispose()
    reopened.initialize()
    assert reopened.state(token) == linked
    clean = reopened.next_round(token, expected=1)
    assert clean.team.round == 2 and clean.team.code == saved.team.code
    assert not clean.cards and not clean.pendingMatchIds and not clean.ready
    reopened.engine.dispose()

    with closing(sqlite3.connect(path)) as db:
        for table in ("cards", "votes", "card_matches"):
            assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    restarted = SQLiteBoard(path)
    restarted.initialize()
    assert restarted.add_card(token, "Новая тема").cards[0].id > 12
    restarted.engine.dispose()


def test_solution_remains_available_after_last_like_is_withdrawn(tmp_path):
    board = SQLiteBoard(tmp_path / "links.db")
    try:
        board.initialize()
        team, owner = board.create_team("", "a", "Маяк", "Аня")
        _, guest = board.join_team("", "b", team.team.code, "Ира")
        _, other = board.create_team("", "c", "Юг", "Саша")
        foreign = board.add_card(other, "Чужая проблема").cards[0].id
        issue = board.add_card(owner, "Сборка").cards[0].id
        win = board.add_card(owner, "Релиз", category="good").cards[-1].id

        def propose(problem_id, category="idea"):
            return board.add_card(
                guest, "Кешировать сборку", category=category, problem_id=problem_id
            )

        board.vote(guest, issue, "like")
        with pytest.raises(InvalidAction):  # An outstanding vote hides the results.
            propose(issue)
        board.vote(guest, win, "like")
        with pytest.raises(UnknownCard):
            propose(foreign)
        with pytest.raises(InvalidAction):
            propose(win)
        with pytest.raises(InvalidAction):
            propose(issue, category="problem")
        assert board.statistics()["totals"]["cards"] == 3

        assert board.vote(guest, issue, "dislike").meetingNeeded is False
        saved = propose(issue)
        assert board.statistics()["totals"]["cards"] == 4
        solution = saved.cards[-1]
        assert not saved.ready and solution.problemId == issue
        with pytest.raises(InvalidAction):
            propose(issue)
        results = board.vote(owner, solution.id, "like")
        assert results.meetingNeeded is True and results.cards[0].likes == 0
        edited = board.edit_card(guest, solution.id, "Включить кеш", solution.text)
        assert edited.cards[-1].problemId == issue
        board.next_round(owner, 1)
        with pytest.raises(UnknownCard):
            propose(issue)
        assert not board.state(guest).cards
    finally:
        board.engine.dispose()


def test_upgrade_with_retired_member_and_history_keeps_scores_until_reset(tmp_path):
    path = tmp_path / "rounds.db"
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT, code TEXT UNIQUE,
                owner_id INTEGER REFERENCES users, round_number INTEGER, forced BOOLEAN);
            CREATE TABLE users (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams,
                name TEXT, name_key TEXT, device_digest BLOB, active BOOLEAN,
                UNIQUE(team_id, name_key));
            CREATE TABLE sessions (digest BLOB PRIMARY KEY, user_id INTEGER REFERENCES users,
                expires INTEGER);
            CREATE TABLE cards (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams,
                round_number INTEGER, author_id INTEGER REFERENCES users, text TEXT, created_at TEXT);
            CREATE INDEX cards_by_round ON cards(team_id, round_number);
            CREATE TABLE votes (user_id INTEGER REFERENCES users, card_id INTEGER REFERENCES cards,
                choice TEXT, PRIMARY KEY(user_id, card_id));
            CREATE INDEX votes_by_card ON votes(card_id);
            CREATE TABLE card_matches (card_id INTEGER PRIMARY KEY REFERENCES cards, claimed BOOLEAN);
            INSERT INTO teams VALUES (1, 'Север', hex(randomblob(6)), NULL, 2, 1);
            INSERT INTO users VALUES (7, 1, 'Аня', 'аня', NULL, 1),
                                     (9, 1, 'Макс', 'макс', NULL, 0);
            UPDATE teams SET owner_id=7;
            INSERT INTO cards VALUES (10, 1, 1, 9, 'Прошлый раунд', '2026-12-24'),
                                     (11, 1, 2, 7, 'Сборка', '2026-12-25'),
                                     (12, 1, 2, 9, 'Ревью', '2026-12-25');
            INSERT INTO votes VALUES (7, 10, 'like'), (9, 11, 'like');
            INSERT INTO card_matches VALUES (10, 1), (11, 0);
        """)
        db.execute(
            "INSERT INTO sessions VALUES (?, 7, ?)",
            (sha256(b"owner").digest(), int(time()) + 3600),
        )

    board = SQLiteBoard(path)
    board.initialize()
    board.initialize()
    state = board.state("owner", "original")
    assert state.team.round == 2 and state.team.ownerId == 7
    assert state.meetingNeeded is True
    assert [card.category for card in state.cards] == ["problem", "problem"]
    assert [member.id for member in state.members] == [7]
    assert [(card.id, card.authorId, card.likes) for card in state.cards] == [
        (11, 7, 1),
        (12, 9, 0),
    ]
    assert state.pendingMatchIds == [11]
    assert board.claim_match("owner", 11)
    board.vote("owner", 12, "like")
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("SELECT COUNT(*) FROM users").fetchone() == (1,)
        assert db.execute("SELECT COUNT(*) FROM cards").fetchone() == (3,)
    new, _ = board.join_team("", "guest", state.team.code, "Макс")
    assert new.me.id > 9
    assert board.next_round("owner", expected=2).team.code == state.team.code
    board.engine.dispose()
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        for table in ("cards", "votes", "card_matches"):
            assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)
