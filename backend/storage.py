"""SQLite adapter for per-team boards and browser-bound demo profiles."""

import secrets
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from time import time
from typing import NamedTuple, get_args
from unicodedata import normalize

from sqlalchemy import (
    URL,
    Boolean,
    CheckConstraint,
    Column,
    Date,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    String,
    Table,
    UniqueConstraint,
    create_engine,
    delete,
    event,
    func,
    inspect,
    select,
    true,
    update,
)
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import Connection
from sqlalchemy.pool import QueuePool

from . import notifications
from .config import Limits
from .domain import (
    Card,
    Category,
    Choice,
    State,
    Team,
    TelegramStatus,
    User,
    snapshot,
    validate_card_text,
)

SESSION_TTL = 7 * 24 * 60 * 60
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CATEGORY_CHECK = "category IN ('problem', 'good', 'idea')"
# Each public event increments one or more anonymous daily counters. Keep
# server-only metrics (e.g. cards and likes) out of both allowlists.
COMMON_EVENTS = {
    "landing": ("landing",),
    "board_opens": ("board_opens",),
    "demo_started": ("demo_started",),
    "demo_invited": ("demo_started", "demo_invited"),
    "demo_replays": ("demo_started", "demo_replays"),
    **{f"demo_step_{i}": (f"demo_step_{i}",) for i in range(1, 6)},
    "demo_finished": ("demo_finished",),
}
CLIENT_EVENTS = {**COMMON_EVENTS, "web_invites": ("web_invites",)}
TELEGRAM_EVENTS = {
    **COMMON_EVENTS,
    "tg_open": ("tg_opens",),
    "tg_invite": ("tg_opens", "tg_invites"),
    "demo_started": ("demo_started", "tg_demo_started"),
    "demo_invited": ("demo_started", "demo_invited", "tg_demo_started"),
    "demo_replays": ("demo_started", "demo_replays", "tg_demo_started"),
    "demo_step_1": ("demo_step_1", "tg_demo_first"),
    "demo_finished": ("demo_finished", "tg_demo_finished"),
}
METRICS = (
    *CLIENT_EVENTS,
    "teams",
    "joined",
    "members",
    "cards",
    "likes",
    "dislikes",
    "matches",
    "rounds",
    "first",
    "repeat",
    "tg_opens",
    "tg_invites",
    "tg_teams",
    "tg_members",
    "tg_demo_started",
    "tg_demo_first",
    "tg_demo_finished",
    "tg_bot_cards",
    "tg_links",
    "tg_subscriptions",
    "tg_reminders",
    "tg_sent",
)

metadata = MetaData()
daily_stats = Table(
    "daily_stats",
    metadata,
    Column("date", Date, primary_key=True),
    *(Column(key, Integer, nullable=False, server_default="0") for key in METRICS),
)
teams = Table(
    "teams",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", String, nullable=False),
    Column("code", String, nullable=False, unique=True),
    # Insert the owner after allocating the team id, in the same transaction.
    Column("owner_id", ForeignKey("users.id")),
    Column("round_number", Integer, nullable=False, server_default="1"),
    Column("forced", Boolean, nullable=False, server_default="0"),
    Column("stats_joined", Boolean, nullable=False, server_default="0"),
    Column("stats_counted", Boolean, nullable=False, server_default="0"),
    Column("stats_rounds", Integer, nullable=False, server_default="0"),
)
users = Table(
    "users",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("team_id", ForeignKey("teams.id"), nullable=False),
    Column("name", String, nullable=False),
    Column("name_key", String, nullable=False),
    Column("device_digest", LargeBinary),
    Column("initial_deck_done", Boolean, nullable=False, server_default="0"),
    UniqueConstraint("team_id", "name_key"),
    sqlite_autoincrement=True,
)
sessions = Table(
    "sessions",
    metadata,
    Column("digest", LargeBinary, primary_key=True),
    Column("user_id", ForeignKey("users.id"), nullable=False),
    Column("expires", Integer, nullable=False),
)
telegram_profiles = Table(
    "telegram_profiles",
    metadata,
    Column("user_id", ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("team_id", ForeignKey("teams.id"), nullable=False),
    Column("telegram_id", Integer, nullable=False),
    Column("enabled", Boolean, nullable=False, server_default="0"),
    Column("voting_notified_until", Integer, nullable=False, server_default="0"),
    UniqueConstraint("team_id", "telegram_id"),
)
telegram_codes = Table(
    "telegram_codes",
    metadata,
    Column("user_id", ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column(
        "session", ForeignKey("sessions.digest", ondelete="CASCADE"), nullable=False
    ),
    Column("digest", LargeBinary, nullable=False, unique=True),
    Column("expires", Integer, nullable=False),
)
telegram_logins = Table(
    "telegram_logins",
    metadata,
    Column(
        "digest", ForeignKey("sessions.digest", ondelete="CASCADE"), primary_key=True
    ),
)
widget_receipts = Table(
    "widget_receipts",
    metadata,
    Column("digest", LargeBinary, primary_key=True),
    Column("expires", Integer, nullable=False),
)
cards = Table(
    "cards",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("team_id", ForeignKey("teams.id"), nullable=False),
    Column("round_number", Integer, nullable=False, server_default="1"),
    Column("author_id", ForeignKey("users.id")),
    Column("former_author_id", Integer),
    Column("former_likes", Integer, nullable=False, server_default="0"),
    Column("text", String, nullable=False),
    Column(
        "category",
        String,
        CheckConstraint(CATEGORY_CHECK),
        nullable=False,
        server_default="problem",
    ),
    Column("problem_id", ForeignKey("cards.id")),
    Column("created_at", String, nullable=False),
    CheckConstraint("(author_id IS NULL) != (former_author_id IS NULL)"),
    sqlite_autoincrement=True,
)
votes = Table(
    "votes",
    metadata,
    Column("user_id", ForeignKey("users.id"), primary_key=True),
    Column("card_id", ForeignKey("cards.id"), primary_key=True),
    Column("choice", String, nullable=False),
    CheckConstraint("choice IN ('like', 'dislike')"),
)
card_matches = Table(
    "card_matches",
    metadata,
    Column("card_id", ForeignKey("cards.id"), primary_key=True),
    Column("claimed", Boolean, nullable=False),
)
Index("cards_by_round", cards.c.team_id, cards.c.round_number)
Index("votes_by_card", votes.c.card_id)
author_id = func.coalesce(cards.c.author_id, cards.c.former_author_id)


class NotLoggedIn(Exception):
    pass


class UnknownCard(Exception):
    pass


class OwnCard(Exception):
    pass


class NotAuthor(Exception):
    pass


class CardChanged(Exception):
    pass


class UnknownTeam(Exception):
    pass


class NameTaken(Exception):
    pass


class Forbidden(Exception):
    pass


class InvalidAction(Exception):
    pass


class CapacityReached(Exception):
    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


class RoundChanged(Exception):
    pass


class UnknownMember(Exception):
    pass


class Viewer(NamedTuple):
    id: int
    team_id: int


class BotTarget(NamedTuple):
    user_id: int
    team_id: int
    round: int
    team_name: str


def _bot_target(db: Connection, telegram_id: int) -> BotTarget | None:
    # A Telegram account can have a different member profile in each team.
    # Consent to notifications is independent of writing to the bot.
    rows = db.execute(
        select(users.c.id, teams.c.id, teams.c.round_number, teams.c.name)
        .select_from(telegram_profiles)
        .join(users, users.c.id == telegram_profiles.c.user_id)
        .join(teams, teams.c.id == users.c.team_id)
        .where(
            telegram_profiles.c.telegram_id == telegram_id,
            telegram_profiles.c.team_id == teams.c.id,
        )
        .limit(2)
    ).all()
    if len(rows) > 1:
        raise InvalidAction
    return BotTarget(*rows[0]) if rows else None


def _digest(token: str) -> bytes:
    return sha256(token.encode()).digest()


def _new_code(db: Connection) -> str:
    # BEGIN IMMEDIATE serializes code allocation and rotation across connections.
    while True:
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(12))
        if db.scalar(select(teams.c.id).where(teams.c.code == code)) is None:
            return code


def _migrate_teams(db: Connection) -> None:
    if "code" in {column["name"] for column in inspect(db).get_columns("teams")}:
        return
    # Preserve the ids from the first, single-team schema.
    db.exec_driver_sql("ALTER TABLE teams ADD COLUMN code TEXT")
    db.exec_driver_sql("CREATE UNIQUE INDEX team_codes ON teams(code)")
    db.exec_driver_sql(
        "ALTER TABLE teams ADD COLUMN owner_id INTEGER REFERENCES users(id)"
    )
    db.exec_driver_sql("ALTER TABLE teams ADD COLUMN forced BOOLEAN NOT NULL DEFAULT 0")
    db.exec_driver_sql("ALTER TABLE users ADD COLUMN device_digest BLOB")
    db.exec_driver_sql("ALTER TABLE users ADD COLUMN active BOOLEAN NOT NULL DEFAULT 1")
    for team_id in db.scalars(select(teams.c.id)).all():
        owner_id = db.scalar(
            select(users.c.id)
            .where(users.c.team_id == team_id)
            .order_by(users.c.id)
            .limit(1)
        )
        db.execute(
            update(teams)
            .where(teams.c.id == team_id)
            .values(code=_new_code(db), owner_id=owner_id)
        )


def _migrate_rounds(db: Connection) -> None:
    # All pre-existing cards belong to their team's first round.
    inspector = inspect(db)
    if "round_number" not in {col["name"] for col in inspector.get_columns("teams")}:
        db.exec_driver_sql(
            "ALTER TABLE teams ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1"
        )
    if "round_number" not in {col["name"] for col in inspector.get_columns("cards")}:
        db.exec_driver_sql(
            "ALTER TABLE cards ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1"
        )


def _migrate_categories(db: Connection) -> None:
    # Add both fields before _migrate_ids copies legacy cards into the new schema.
    columns = {col["name"] for col in inspect(db).get_columns("cards")}
    if "category" not in columns:
        db.exec_driver_sql(
            "ALTER TABLE cards ADD COLUMN category TEXT NOT NULL DEFAULT 'problem' "
            f"CHECK ({CATEGORY_CHECK})"
        )
    if "problem_id" not in columns:
        db.exec_driver_sql(
            "ALTER TABLE cards ADD COLUMN problem_id INTEGER REFERENCES cards(id)"
        )


def _delete_profile(db: Connection, user_id: int) -> None:
    # Keep the card and its score without accumulating inactive profiles or votes.
    liked = select(votes.c.card_id).where(
        votes.c.user_id == user_id, votes.c.choice == "like"
    )
    db.execute(
        update(cards)
        .where(cards.c.id.in_(liked))
        .values(former_likes=cards.c.former_likes + 1)
    )
    db.execute(
        update(cards)
        .where(cards.c.author_id == user_id)
        .values(author_id=None, former_author_id=user_id)
    )
    db.execute(delete(votes).where(votes.c.user_id == user_id))
    db.execute(delete(sessions).where(sessions.c.user_id == user_id))
    db.execute(delete(users).where(users.c.id == user_id))


def _migrate_ids(db: Connection) -> None:
    # SQLite cannot add AUTOINCREMENT in place. Rebuild inside the same write
    # transaction so stale tabs never target a reused card or profile ID.
    if "active" not in {col["name"] for col in inspect(db).get_columns("users")}:
        return
    tables = (users, cards, sessions, votes, card_matches)
    db.exec_driver_sql("CREATE TEMP TABLE owners AS SELECT id, owner_id FROM teams")
    db.execute(update(teams).values(owner_id=None))
    for table in reversed(tables):
        db.exec_driver_sql(
            f"CREATE TEMP TABLE old_{table.name} AS SELECT * FROM {table.name}"
        )
        table.drop(db)
    for table in tables:
        table.create(db)
        cols = ", ".join(
            col.name
            for col in table.c
            if col.name not in {"former_likes", "former_author_id"}
        )
        db.exec_driver_sql(
            f"INSERT INTO {table.name} ({cols}) SELECT {cols} FROM old_{table.name}"
        )
    db.exec_driver_sql(
        "UPDATE teams SET owner_id=(SELECT owner_id FROM owners WHERE owners.id=teams.id)"
    )
    for user_id in (
        db.exec_driver_sql("SELECT id FROM old_users WHERE active=0").scalars().all()
    ):
        _delete_profile(db, user_id)
    for table in tables:
        db.exec_driver_sql(f"DROP TABLE temp.old_{table.name}")
    db.exec_driver_sql("DROP TABLE temp.owners")


def _viewer(db: Connection, token: str) -> Viewer | None:
    row = db.execute(
        select(users.c.id, users.c.team_id)
        .join(sessions)
        .where(
            sessions.c.digest == _digest(token),
            sessions.c.expires > time(),
        )
    ).one_or_none()
    return Viewer(*row) if row else None


def _require_viewer(db: Connection, token: str) -> Viewer:
    viewer = _viewer(db, token)
    if viewer is None:
        raise NotLoggedIn
    return viewer


def _require_owner(db: Connection, token: str) -> Viewer:
    viewer = _require_viewer(db, token)
    if (
        db.scalar(select(teams.c.owner_id).where(teams.c.id == viewer.team_id))
        != viewer.id
    ):
        raise Forbidden
    return viewer


def _current_round(db: Connection, viewer: Viewer, expected: int | None = None) -> int:
    number = db.scalar(select(teams.c.round_number).where(teams.c.id == viewer.team_id))
    if expected is not None and number != expected:
        raise RoundChanged
    return number


def _round_cards(viewer: Viewer, number: int):
    return (cards.c.team_id == viewer.team_id) & (cards.c.round_number == number)


def _state(db: Connection, viewer: Viewer) -> State:
    team = (
        db.execute(
            select(
                teams.c.id,
                teams.c.name,
                teams.c.code,
                teams.c.owner_id.label("ownerId"),
                teams.c.round_number.label("round"),
                teams.c.forced,
            ).where(teams.c.id == viewer.team_id)
        )
        .mappings()
        .one()
    )
    members = (
        db.execute(
            select(users.c.id, users.c.name, users.c.initial_deck_done)
            .where(users.c.team_id == viewer.team_id)
            .order_by(users.c.id)
        )
        .mappings()
        .all()
    )
    scope = _round_cards(viewer, team["round"])
    deck = (
        db.execute(
            select(
                cards.c.id,
                cards.c.text,
                cards.c.category,
                cards.c.problem_id.label("problemId"),
                author_id.label("authorId"),
                cards.c.former_likes,
                cards.c.created_at.label("createdAt"),
            )
            .where(scope)
            .order_by(cards.c.id)
        )
        .mappings()
        .all()
    )
    decisions = db.execute(
        select(votes.c.user_id, votes.c.card_id, votes.c.choice)
        .join_from(votes, cards, cards.c.id == votes.c.card_id)
        .join(users, users.c.id == votes.c.user_id)
        .where(scope, users.c.team_id == viewer.team_id)
    )
    unclaimed = db.scalars(
        select(card_matches.c.card_id)
        .join(cards)
        .where(
            scope,
            cards.c.author_id == viewer.id,
            card_matches.c.claimed.is_(False),
        )
    )
    state = snapshot(
        Team.model_validate(team),
        viewer.id,
        [User.model_validate(row) for row in members],
        [Card.model_validate(row) for row in deck],
        decisions.tuples(),
        frozenset(unclaimed),
        former_likes={row["id"]: row["former_likes"] for row in deck},
    )
    state.initialDeckDone = next(
        row["initial_deck_done"] for row in members if row["id"] == viewer.id
    )
    if bot := db.info.get("telegram_bot"):
        enabled = db.scalar(
            select(telegram_profiles.c.enabled).where(
                telegram_profiles.c.user_id == viewer.id,
                telegram_profiles.c.team_id == viewer.team_id,
            )
        )
        state.telegram = TelegramStatus(
            bot=bot,
            linked=enabled is not None,
            enabled=bool(enabled),
            webLogin=db.info["web_login"],
        )
    return state


def _record(db: Connection, *metrics: str) -> None:
    if not metrics:
        return
    today = datetime.now(UTC).date()
    db.execute(
        insert(daily_stats)
        .values(date=today, **dict.fromkeys(metrics, 1))
        .on_conflict_do_update(
            index_elements=["date"],
            set_={key: daily_stats.c[key] + 1 for key in metrics},
        )
    )


def _qualifies(db: Connection, viewer: Viewer, state: State) -> bool:
    if not state.ready or len(state.members) < 2:
        return False
    # Automatic results require voting. A facilitator can also open an empty poll.
    if not state.team.forced:
        return True
    voted = (
        select(votes.c.card_id)
        .join(cards)
        .where(_round_cards(viewer, state.team.round))
    )
    return db.scalar(select(voted.exists()))


def _migrate_statistics(db: Connection) -> None:
    # Existing rows keep their counts. Earlier sources cannot be inferred.
    columns = {col["name"] for col in inspect(db).get_columns("daily_stats")}
    for metric in METRICS:
        if metric not in columns:
            db.exec_driver_sql(
                f"ALTER TABLE daily_stats ADD COLUMN {metric} INTEGER NOT NULL DEFAULT 0"
            )
    if "stats_joined" in {col["name"] for col in inspect(db).get_columns("teams")}:
        return
    for column in ("stats_joined", "stats_counted", "stats_rounds"):
        db.exec_driver_sql(
            f"ALTER TABLE teams ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"
        )
    # Already-reached milestones must not be attributed to the upgrade day.
    existing = select(teams.c.id, teams.c.owner_id).where(teams.c.owner_id.is_not(None))
    for team_id, owner_id in db.execute(existing).all():
        viewer = Viewer(owner_id, team_id)
        state = _state(db, viewer)
        if len(state.members) >= 2:
            db.execute(
                update(teams)
                .where(teams.c.id == team_id)
                .values(stats_joined=True, stats_counted=_qualifies(db, viewer, state))
            )


def _remember_finished_decks(db: Connection, state: State) -> None:
    finished = state.finished_decks()
    if not finished:
        return
    db.execute(
        update(users)
        .where(
            users.c.team_id == state.team.id,
            users.c.id.in_(finished),
            users.c.initial_deck_done.is_(False),
        )
        .values(initial_deck_done=True)
    )
    if state.me.id in finished:
        state.initialDeckDone = True


def _results_after_write(
    db: Connection,
    viewer: Viewer,
    *metrics: str,
    event: str,
    match_id: int | None = None,
) -> State:
    state = _state(db, viewer)
    if event in ("vote", "remove"):
        _remember_finished_decks(db, state)
    if _qualifies(db, viewer, state):
        # A new card can reopen voting in a round already counted. Only advancing
        # the round clears this flag, and only the first two milestones are unique.
        marked = db.execute(
            update(teams)
            .where(teams.c.id == viewer.team_id, teams.c.stats_counted.is_(False))
            .values(stats_counted=True, stats_rounds=teams.c.stats_rounds + 1)
        )
        if marked.rowcount == 1:
            completed = db.scalar(
                select(teams.c.stats_rounds).where(teams.c.id == viewer.team_id)
            )
            metrics += ("rounds",)
            if completed == 1:
                metrics += ("first",)
            elif completed == 2:
                metrics += ("repeat",)
    _record(db, *metrics)
    if db.info.get("telegram_bot"):
        notifications.after_write(db, state, event=event, match_id=match_id)
    return state


def _invited_team(db: Connection, code: str) -> tuple[int, str]:
    normalized = "".join(code.replace("-", "").split()).upper()
    team = db.execute(
        select(teams.c.id, teams.c.name).where(teams.c.code == normalized)
    ).one_or_none()
    if team is None:
        raise UnknownTeam
    return team.id, team.name


def _enter_team(
    db: Connection,
    old_token: str,
    device: str,
    team_id: int,
    name: str,
    max_members: int,
    *,
    telegram_source: bool,
    telegram_id: int | None,
    creating: bool = False,
) -> tuple[State, str]:
    from . import telegram

    if not device:
        raise InvalidAction
    if telegram_id is not None and not creating:
        # A signed identity takes precedence over the requested nickname
        # and can return even to a full team. Keep the original device.
        linked = telegram.linked_viewer(db, team_id, telegram_id)
        if linked is not None:
            return telegram.login(db, linked, old_token)
    key = normalize("NFC", name.strip()).casefold()
    member = db.execute(
        select(users.c.id, users.c.device_digest).where(
            users.c.team_id == team_id,
            users.c.name_key == key,
        )
    ).one_or_none()
    if member is not None:
        # Existing browser profiles require explicit linking, even on the
        # original device. Auto-link only a newly created membership.
        if (
            telegram_id is not None
            or not member.device_digest
            or not secrets.compare_digest(member.device_digest, _digest(device))
        ):
            raise NameTaken
        user_id = member.id
    else:
        count = db.scalar(
            select(func.count()).select_from(users).where(users.c.team_id == team_id)
        )
        if count >= max_members:
            raise CapacityReached(
                f"В команде нет свободных мест. Лимит участников — {max_members}. "
                "Создатель может удалить неактивного участника."
            )
        user_id = db.execute(
            insert(users).values(
                team_id=team_id,
                name=name.strip(),
                name_key=key,
                device_digest=_digest(device),
            )
        ).inserted_primary_key[0]
        if telegram_id is not None:
            telegram.bind(db, Viewer(user_id, team_id), telegram_id)
        changed = update(teams).where(teams.c.id == team_id).values(forced=False)
        if creating:
            changed = changed.values(owner_id=user_id)
            metrics = ("teams", "tg_teams") if telegram_source else ("teams",)
        else:
            metrics = ("members", "tg_members") if telegram_source else ("members",)
        db.execute(changed)
        if count == 1:
            joined = db.execute(
                update(teams)
                .where(teams.c.id == team_id, teams.c.stats_joined.is_(False))
                .values(stats_joined=True)
            )
            if joined.rowcount == 1:
                metrics += ("joined",)
        _record(db, *metrics)
    token = _new_session(db, old_token, user_id)
    state = _state(db, Viewer(user_id, team_id))
    if member is None and not creating and db.info.get("telegram_bot"):
        notifications.after_write(db, state, event="join")
    return state, token


def _new_session(db: Connection, old_token: str, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    db.execute(
        delete(sessions).where(
            (sessions.c.digest == _digest(old_token)) | (sessions.c.expires <= time())
        )
    )
    db.execute(
        insert(sessions).values(
            digest=_digest(token),
            user_id=user_id,
            expires=int(time()) + SESSION_TTL,
        )
    )
    return token


class SQLiteBoard:
    def __init__(
        self,
        path: str | Path,
        limits: Limits | None = None,
        *,
        telegram_bot: str | None = None,
        web_login: bool = False,
    ):
        self.limits = limits or Limits.from_env()
        self.telegram_bot = telegram_bot
        self.web_login = web_login
        # One connection also makes ':memory:' databases usable across worker threads.
        self.engine = create_engine(
            URL.create("sqlite", database=str(path)),
            connect_args={
                "check_same_thread": False,
                "autocommit": sqlite3.LEGACY_TRANSACTION_CONTROL,
                "isolation_level": None,
            },
            poolclass=QueuePool,
            pool_size=1,
            max_overflow=0,
            hide_parameters=True,
        )

        @event.listens_for(self.engine, "connect")
        def foreign_keys(connection, record):
            connection.execute("PRAGMA foreign_keys=ON")
            record.info["telegram_bot"] = telegram_bot
            record.info["web_login"] = web_login

    def initialize(self):
        path = self.engine.url.database
        if path and path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        with self.transaction(write=True) as db:
            first_install = not inspect(db).has_table(card_matches.name)
            # Legacy upgrades rebuild users and sessions. Create dependent
            # profile tables only after those foreign key targets are final.
            profiles = (telegram_profiles, telegram_codes, telegram_logins)
            metadata.create_all(
                db, tables=[t for t in metadata.tables.values() if t not in profiles]
            )
            _migrate_teams(db)
            _migrate_rounds(db)
            _migrate_categories(db)
            # Add the flag before older installations rebuild the users table.
            seed_decks = "initial_deck_done" not in {
                col["name"] for col in inspect(db).get_columns("users")
            }
            if seed_decks:
                db.exec_driver_sql(
                    "ALTER TABLE users ADD COLUMN initial_deck_done BOOLEAN NOT NULL DEFAULT 0"
                )
            if first_install:
                # Do not announce likes that predate the notification feature.
                db.execute(
                    insert(card_matches).from_select(
                        ["card_id", "claimed"],
                        select(votes.c.card_id, true())
                        .where(votes.c.choice == "like")
                        .distinct(),
                    )
                )
            _migrate_ids(db)
            metadata.create_all(db, tables=profiles)
            _migrate_statistics(db)
            if seed_decks:
                existing = select(teams.c.id, teams.c.owner_id).where(
                    teams.c.owner_id.is_not(None)
                )
                for team_id, owner_id in db.execute(existing).all():
                    _remember_finished_decks(db, _state(db, Viewer(owner_id, team_id)))
            notifications.initialize(db)

    def guest(self) -> State:
        return State(
            telegram=TelegramStatus(bot=self.telegram_bot, webLogin=self.web_login)
            if self.telegram_bot
            else None
        )

    @contextmanager
    def transaction(self, *, write=False):
        # Explicit BEGIN includes reads in the snapshot on all sqlite3 versions.
        with self.engine.begin() as db:
            db.exec_driver_sql("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db

    def consume_widget_login(self, signature: str, expires: int) -> bool:
        """A signed widget response can be used once, including across restarts."""
        with self.transaction(write=True) as db:
            now = int(time())
            db.execute(delete(widget_receipts).where(widget_receipts.c.expires <= now))
            if expires <= now:
                return False
            result = db.execute(
                insert(widget_receipts)
                .values(digest=_digest(signature), expires=expires)
                .on_conflict_do_nothing()
            )
            return result.rowcount == 1

    def record_event(self, event: str, *, telegram: bool = False) -> None:
        events = TELEGRAM_EVENTS if telegram else CLIENT_EVENTS
        if event not in events:
            raise ValueError("Unknown client event")
        metrics = events[event]
        with self.transaction(write=True) as db:
            _record(db, *metrics)

    def statistics(self) -> dict:
        with self.transaction() as db:
            today = datetime.now(UTC).date()
            start = today - timedelta(days=29)
            rows = db.execute(
                select(daily_stats).where(daily_stats.c.date.between(start, today))
            ).mappings()
            by_date = {row["date"]: row for row in rows}
            sums = [
                func.coalesce(func.sum(daily_stats.c[key]), 0).label(key)
                for key in METRICS
            ]
            totals = db.execute(select(*sums)).mappings().one()
            days = []
            for offset in range(30):
                day = start + timedelta(days=offset)
                values = by_date.get(day, {})
                days.append(
                    {
                        "date": day.isoformat(),
                        **{key: values.get(key, 0) for key in METRICS},
                    }
                )
            return {"days": days, "totals": dict(totals)}

    def state(self, token: str, device: str = "") -> State:
        with self.transaction(write=bool(device)) as db:
            viewer = _viewer(db, token)
            if viewer is None:
                return self.guest()
            if device:
                # Only a valid pre-migration session can bind a legacy profile.
                db.execute(
                    update(users)
                    .where(
                        users.c.id == viewer.id,
                        users.c.team_id == viewer.team_id,
                        users.c.device_digest.is_(None),
                    )
                    .values(device_digest=_digest(device))
                )
            return _state(db, viewer)

    def session_viewer(self, token: str) -> Viewer | None:
        with self.transaction() as db:
            return _viewer(db, token)

    def create_team(
        self,
        old_token: str,
        device: str,
        team_name: str,
        name: str,
        *,
        telegram: bool = False,
        telegram_id: int | None = None,
    ) -> tuple[State, str]:
        with self.transaction(write=True) as db:
            if (
                db.scalar(select(func.count()).select_from(teams))
                >= self.limits.max_teams
            ):
                raise CapacityReached(
                    f"Достигнут лимит команд — {self.limits.max_teams}. "
                    "Можно войти в существующую команду."
                )
            team_id = db.execute(
                insert(teams).values(name=team_name, code=_new_code(db))
            ).inserted_primary_key[0]
            return _enter_team(
                db,
                old_token,
                device,
                team_id,
                name,
                self.limits.max_members,
                creating=True,
                telegram_source=telegram,
                telegram_id=telegram_id,
            )

    def invitation_name(self, code: str) -> str:
        with self.transaction() as db:
            _, name = _invited_team(db, code)
            return name

    def join_team(
        self,
        old_token: str,
        device: str,
        code: str,
        name: str,
        *,
        telegram: bool = False,
        telegram_id: int | None = None,
    ) -> tuple[State, str]:
        with self.transaction(write=True) as db:
            team_id, _ = _invited_team(db, code)
            return _enter_team(
                db,
                old_token,
                device,
                team_id,
                name,
                self.limits.max_members,
                telegram_source=telegram,
                telegram_id=telegram_id,
            )

    def logout(self, token: str) -> State:
        with self.transaction(write=True) as db:
            db.execute(delete(sessions).where(sessions.c.digest == _digest(token)))
            return self.guest()

    def remove_member(self, token: str, user_id: int) -> State:
        with self.transaction(write=True) as db:
            viewer = _require_owner(db, token)
            if user_id == viewer.id:
                raise InvalidAction
            if (
                db.scalar(select(users.c.team_id).where(users.c.id == user_id))
                != viewer.team_id
            ):
                raise UnknownMember
            notifications.unsubscribe(db, user_id)
            _delete_profile(db, user_id)
            db.execute(
                update(teams)
                .where(teams.c.id == viewer.team_id)
                .values(code=_new_code(db))
            )
            return _results_after_write(db, viewer, event="remove")

    def next_round(self, token: str, expected: int) -> State:
        with self.transaction(write=True) as db:
            viewer = _require_owner(db, token)
            # Only one tab can advance from a given round. The invitation and
            # membership belong to the team and survive the transition.
            result = db.execute(
                update(teams)
                .where(teams.c.id == viewer.team_id, teams.c.round_number == expected)
                .values(round_number=expected + 1, forced=False, stats_counted=False)
            )
            if result.rowcount != 1:
                raise RoundChanged
            db.execute(
                update(users)
                .where(users.c.team_id == viewer.team_id)
                .values(initial_deck_done=False)
            )
            # Include any older rounds left by previous versions of this team.
            scope = cards.c.team_id == viewer.team_id
            ids = select(cards.c.id).where(scope)
            db.execute(delete(votes).where(votes.c.card_id.in_(ids)))
            db.execute(delete(card_matches).where(card_matches.c.card_id.in_(ids)))
            db.execute(delete(cards).where(scope))
            state = _state(db, viewer)
            if self.telegram_bot:
                notifications.after_write(db, state, event="round")
            return state

    def start_discussion(self, token: str, expected: int | None = None) -> State:
        with self.transaction(write=True) as db:
            viewer = _require_owner(db, token)
            number = _current_round(db, viewer, expected)
            exists = select(cards.c.id).where(_round_cards(viewer, number)).exists()
            if not db.scalar(select(exists)):
                raise InvalidAction
            db.execute(
                update(teams).where(teams.c.id == viewer.team_id).values(forced=True)
            )
            return _results_after_write(db, viewer, event="discussion")

    def add_card(
        self,
        token: str,
        text: str,
        expected: int | None = None,
        *,
        category: Category = "problem",
        problem_id: int | None = None,
    ) -> State:
        with self.transaction(write=True) as db:
            viewer = _require_viewer(db, token)
            number = _current_round(db, viewer, expected)
            return self._add_card(
                db, viewer, number, text, category, problem_id=problem_id
            )

    def bot_target(self, telegram_id: int) -> BotTarget | None:
        with self.transaction() as db:
            return _bot_target(db, telegram_id)

    def add_bot_card(
        self, telegram_id: int, target: BotTarget, text: str, category: Category
    ) -> State:
        with self.transaction(write=True) as db:
            # A draft must never follow a changed profile to another board.
            current = _bot_target(db, telegram_id)
            if (
                current is None
                or current.user_id != target.user_id
                or current.team_id != target.team_id
            ):
                raise Forbidden
            if current.round != target.round:
                raise RoundChanged
            viewer = Viewer(current.user_id, current.team_id)
            return self._add_card(db, viewer, current.round, text, category, bot=True)

    def _add_card(
        self,
        db: Connection,
        viewer: Viewer,
        number: int,
        text: str,
        category: Category,
        *,
        problem_id: int | None = None,
        bot: bool = False,
    ) -> State:
        text = validate_card_text(text)
        if category not in get_args(Category):
            raise ValueError("Invalid card category")
        if problem_id is not None:
            if category != "idea" or type(problem_id) is not int:
                raise InvalidAction
            # Recheck the live results inside this write transaction. The snapshot
            # is scoped to the current team and round and includes former likes.
            state = _state(db, viewer)
            problem = next((c for c in state.cards if c.id == problem_id), None)
            if problem is None:
                raise UnknownCard
            if not state.ready or problem.category != "problem" or not problem.likes:
                raise InvalidAction
        count = db.scalar(
            select(func.count()).select_from(cards).where(_round_cards(viewer, number))
        )
        if count >= self.limits.max_cards:
            raise CapacityReached(
                f"Достигнут лимит карточек в этом раунде — {self.limits.max_cards}. "
                "Создатель может начать следующий раунд."
            )
        db.execute(
            insert(cards).values(
                team_id=viewer.team_id,
                round_number=number,
                author_id=viewer.id,
                text=text,
                category=category,
                problem_id=problem_id,
                created_at=datetime.now(UTC).isoformat(),
            )
        )
        db.execute(
            update(teams).where(teams.c.id == viewer.team_id).values(forced=False)
        )
        metrics = ("cards", "tg_bot_cards") if bot else ("cards",)
        _record(db, *metrics)
        state = _state(db, viewer)
        if self.telegram_bot:
            notifications.after_write(db, state, event="card")
        return state

    def edit_card(
        self,
        token: str,
        card_id: int,
        text: str,
        original_text: str,
        expected: int | None = None,
    ) -> State:
        with self.transaction(write=True) as db:
            viewer = _require_viewer(db, token)
            number = _current_round(db, viewer, expected)
            scope = _round_cards(viewer, number) & (cards.c.id == card_id)
            card = db.execute(
                select(cards.c.author_id, cards.c.text).where(scope)
            ).one_or_none()
            if card is None:
                raise UnknownCard
            if card.author_id != viewer.id:
                raise NotAuthor
            if card.text != original_text and card.text != text:
                raise CardChanged
            # A correction preserves the votes, matches and current decision.
            db.execute(update(cards).where(scope).values(text=text))
            return _state(db, viewer)

    def vote(self, token: str, card_id: int, choice: Choice) -> State:
        with self.transaction(write=True) as db:
            viewer = _require_viewer(db, token)
            author = db.scalar(
                select(author_id).where(
                    cards.c.id == card_id,
                    _round_cards(viewer, _current_round(db, viewer)),
                )
            )
            if author is None:
                raise UnknownCard
            if author == viewer.id:
                raise OwnCard
            changed = db.execute(
                insert(votes)
                .values(user_id=viewer.id, card_id=card_id, choice=choice)
                .on_conflict_do_update(
                    index_elements=["user_id", "card_id"],
                    set_={"choice": choice},
                    where=votes.c.choice != choice,
                )
            )
            metrics = []
            if choice == "dislike" and changed.rowcount == 1:
                metrics.append("dislikes")
            if choice == "like" and changed.rowcount == 1:
                metrics.append("likes")
                match = db.execute(
                    insert(card_matches)
                    .values(card_id=card_id, claimed=False)
                    .on_conflict_do_nothing()
                )
                if match.rowcount == 1:
                    metrics.append("matches")
            return _results_after_write(
                db,
                viewer,
                *metrics,
                event="vote",
                match_id=card_id if "matches" in metrics else None,
            )

    def claim_match(self, token: str, card_id: int) -> bool:
        with self.transaction(write=True) as db:
            viewer = _require_viewer(db, token)
            own_card = select(cards.c.former_likes).where(
                cards.c.id == card_id,
                _round_cards(viewer, _current_round(db, viewer)),
                cards.c.author_id == viewer.id,
            )
            former_likes = db.scalar(own_card)
            if former_likes is None:
                raise UnknownCard
            # Recheck at claim time: the last like might have been withdrawn.
            has_like = (
                select(votes.c.card_id)
                .where(votes.c.card_id == card_id, votes.c.choice == "like")
                .exists()
            )
            result = db.execute(
                update(card_matches)
                .where(
                    card_matches.c.card_id == card_id,
                    card_matches.c.claimed.is_(False),
                    true() if former_likes else has_like,
                )
                .values(claimed=True)
            )
            return result.rowcount == 1
