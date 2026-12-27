"""Verify signed Mini App launches and bind them to team members."""

import hmac
import json
import re
import secrets
from time import time
from typing import NamedTuple
from urllib.parse import parse_qsl

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import Connection

from . import notifications, storage
from .domain import State
from .storage import (
    SQLiteBoard,
    Viewer,
    cards,
    sessions,
    teams,
    telegram_codes,
    telegram_logins,
    telegram_profiles,
    users,
    votes,
)

CODE_TTL = 300
LAUNCH_TTL = 600


class InvalidLaunch(Exception):
    pass


class WrongProfile(Exception):
    pass


class LinkConflict(Exception):
    pass


class InvalidCode(Exception):
    pass


class Identity(NamedTuple):
    id: int
    avatar: str | None


def verify(init_data: str, token: str) -> Identity:
    """Check the exact decoded fields before using any account information."""
    if not token or not init_data or len(init_data) > 8192:
        raise InvalidLaunch
    try:
        pairs = parse_qsl(
            init_data,
            keep_blank_values=True,
            strict_parsing=True,
            errors="strict",
            max_num_fields=32,
        )
        fields = dict(pairs)
        if len(pairs) != len(fields) or any(
            not re.fullmatch(r"[a-zA-Z0-9_]+", k) or "\n" in v or "\r" in v
            for k, v in pairs
        ):
            raise InvalidLaunch
        claimed = fields.pop("hash")
        check = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
        secret = hmac.digest(b"WebAppData", token.encode(), "sha256")
        expected = hmac.digest(secret, check.encode(), "sha256").hex()
        if not hmac.compare_digest(claimed.encode(), expected.encode()):
            raise InvalidLaunch
        if not -30 <= int(time()) - int(fields["auth_date"]) <= LAUNCH_TTL:
            raise InvalidLaunch
        user = json.loads(fields["user"])
        if not isinstance(user, dict) or user.get("is_bot"):
            raise InvalidLaunch
        uid = user["id"]
        if type(uid) is not int or not 0 < uid < 2**52:
            raise InvalidLaunch
    except (ValueError, KeyError, RecursionError) as exc:
        raise InvalidLaunch from exc
    photo = user.get("photo_url")
    if (
        not isinstance(photo, str)
        or ".." in photo.split("/")
        or not re.fullmatch(
            r"https://(?:t\.me/i/userpic|cdn[0-9]*\.telesco\.pe)/[A-Za-z0-9_./=-]{1,2048}",
            photo,
        )
    ):
        photo = None
    return Identity(uid, photo)


def linked_viewer(db: Connection, team_id: int, telegram_id: int) -> Viewer | None:
    user_id = db.scalar(
        select(telegram_profiles.c.user_id)
        .join(users, users.c.id == telegram_profiles.c.user_id)
        .where(
            telegram_profiles.c.telegram_id == telegram_id,
            telegram_profiles.c.team_id == team_id,
            users.c.team_id == team_id,
        )
    )
    return Viewer(user_id, team_id) if user_id is not None else None


def bind(db: Connection, viewer: Viewer, telegram_id: int) -> None:
    result = db.execute(
        insert(telegram_profiles)
        .values(user_id=viewer.id, team_id=viewer.team_id, telegram_id=telegram_id)
        .on_conflict_do_nothing()
    )
    # Never change an existing subscription or merge two members by name.
    if result.rowcount:
        storage._record(db, "tg_links")
    elif not db.scalar(
        select(telegram_profiles.c.user_id).where(
            telegram_profiles.c.user_id == viewer.id,
            telegram_profiles.c.telegram_id == telegram_id,
        )
    ):
        raise LinkConflict
    db.execute(delete(telegram_codes).where(telegram_codes.c.user_id == viewer.id))


def login(db: Connection, viewer: Viewer, old_token: str) -> tuple[State, str]:
    # The initial browser still owns its device cookie after a Telegram login.
    token = storage._new_session(db, old_token, viewer.id)
    db.execute(insert(telegram_logins).values(digest=storage._digest(token)))
    return storage._state(db, viewer), token


class Profiles:
    def __init__(self, store: SQLiteBoard):
        self.store = store

    def list_for(self, identity: Identity) -> dict:
        with self.store.transaction() as db:
            rows = db.execute(
                select(
                    teams.c.id.label("teamId"),
                    teams.c.name.label("teamName"),
                    teams.c.round_number.label("round"),
                    users.c.name,
                    (func.count(cards.c.id) - func.count(votes.c.card_id)).label(
                        "remaining"
                    ),
                )
                .select_from(telegram_profiles)
                .join(users, users.c.id == telegram_profiles.c.user_id)
                .join(teams, teams.c.id == users.c.team_id)
                # Keep empty rounds and cards whose author has left (NULL).
                .outerjoin(
                    cards,
                    (cards.c.team_id == teams.c.id)
                    & (cards.c.round_number == teams.c.round_number)
                    & cards.c.author_id.is_distinct_from(users.c.id),
                )
                .outerjoin(
                    votes,
                    (votes.c.card_id == cards.c.id) & (votes.c.user_id == users.c.id),
                )
                .where(
                    telegram_profiles.c.telegram_id == identity.id,
                    telegram_profiles.c.team_id == teams.c.id,
                )
                .group_by(
                    teams.c.id,
                    teams.c.name,
                    teams.c.round_number,
                    users.c.id,
                    users.c.name,
                )
                .order_by(teams.c.id)
            )
            return {
                "profiles": [dict(row) for row in rows.mappings()],
                "avatar": identity.avatar,
            }

    def restore(
        self, token: str, identity: Identity, team_id: int
    ) -> tuple[State, str]:
        with self.store.transaction(write=True) as db:
            viewer = linked_viewer(db, team_id, identity.id)
            if viewer is None:
                raise WrongProfile
            return login(db, viewer, token)

    def link(self, token: str, identity: Identity) -> State:
        with self.store.transaction(write=True) as db:
            viewer = storage._require_viewer(db, token)
            bind(db, viewer, identity.id)
            return storage._state(db, viewer)

    def code(self, token: str) -> dict:
        with self.store.transaction(write=True) as db:
            viewer = storage._require_viewer(db, token)
            if db.scalar(
                select(telegram_profiles.c.user_id).where(
                    telegram_profiles.c.user_id == viewer.id
                )
            ):
                raise LinkConflict
            db.execute(
                delete(telegram_codes).where(
                    (telegram_codes.c.user_id == viewer.id)
                    | (telegram_codes.c.expires <= time())
                )
            )
            code = "".join(secrets.choice(storage.CODE_ALPHABET) for _ in range(12))
            db.execute(
                insert(telegram_codes).values(
                    user_id=viewer.id,
                    session=storage._digest(token),
                    digest=storage._digest(code),
                    expires=int(time()) + CODE_TTL,
                )
            )
            return {"code": code, "expiresIn": CODE_TTL}

    def redeem(self, token: str, identity: Identity, code: str) -> tuple[State, str]:
        normalized = "".join(code.replace("-", "").split()).upper()
        with self.store.transaction(write=True) as db:
            # One transaction consumes a code from a still active browser session.
            row = db.execute(
                select(users.c.id, users.c.team_id)
                .select_from(telegram_codes)
                .join(users, users.c.id == telegram_codes.c.user_id)
                .join(sessions, sessions.c.digest == telegram_codes.c.session)
                .where(
                    telegram_codes.c.digest == storage._digest(normalized),
                    telegram_codes.c.expires > time(),
                    sessions.c.expires > time(),
                    sessions.c.user_id == users.c.id,
                )
            ).one_or_none()
            if row is None:
                raise InvalidCode
            viewer = Viewer(*row)
            bind(db, viewer, identity.id)
            return login(db, viewer, token)

    def unlink(self, token: str) -> State:
        with self.store.transaction(write=True) as db:
            viewer = storage._require_viewer(db, token)
            notifications.unsubscribe(db, viewer.id)
            db.execute(
                delete(telegram_codes).where(telegram_codes.c.user_id == viewer.id)
            )
            db.execute(
                delete(telegram_profiles).where(
                    telegram_profiles.c.user_id == viewer.id
                )
            )
            # Close other sessions established using this link, not browser logins.
            db.execute(
                delete(sessions).where(
                    sessions.c.user_id == viewer.id,
                    sessions.c.digest.in_(select(telegram_logins.c.digest)),
                    sessions.c.digest != storage._digest(token),
                )
            )
            return storage._state(db, viewer)

    def subscribe(self, token: str, identity: Identity | None, enabled: bool) -> State:
        with self.store.transaction(write=True) as db:
            viewer = storage._require_viewer(db, token)
            rule = telegram_profiles.c.user_id == viewer.id
            if enabled:
                if identity is None:
                    raise InvalidLaunch
                rule &= telegram_profiles.c.telegram_id == identity.id
            previous = db.scalar(select(telegram_profiles.c.enabled).where(rule))
            if previous is None:
                raise WrongProfile
            if previous != enabled:
                db.execute(
                    update(telegram_profiles).where(rule).values(enabled=enabled)
                )
                if enabled:
                    storage._record(db, "tg_subscriptions")
            if not enabled:
                notifications.unsubscribe(db, viewer.id)
            return storage._state(db, viewer)

    def remind(self, token: str, expected: int) -> int:
        with self.store.transaction(write=True) as db:
            viewer = storage._require_owner(db, token)
            storage._current_round(db, viewer, expected)
            queued = notifications.remind(db, storage._state(db, viewer))
            if queued:
                storage._record(db, "tg_reminders")
            return queued
