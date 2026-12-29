"""Transactional Telegram outbox for the single-process SQLite board."""

import asyncio
import logging
from http.client import HTTPException
from time import time
from typing import TYPE_CHECKING, NamedTuple

from sqlalchemy import (
    Column,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    UniqueConstraint,
    delete,
    func,
    select,
    update,
)
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from . import bot_api
from .domain import State

if TYPE_CHECKING:
    from .storage import SQLiteBoard

MATCH_WINDOW = 30

metadata = MetaData()
progress = Table(
    "telegram_progress",
    metadata,
    Column("team_id", Integer, primary_key=True),
    Column("outcome", String),
    Column("remind_after", Integer, nullable=False, server_default="0"),
)
outbox = Table(
    "telegram_outbox",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("team_id", Integer, nullable=False),
    Column("round_number", Integer, nullable=False),
    Column("user_id", Integer, nullable=False),
    Column("kind", String, nullable=False),
    Column("match_id", Integer, nullable=False, server_default="0"),
    Column("first_card", Integer),
    Column("previous", String),
    Column("due", Integer, nullable=False),
    Column("attempts", Integer, nullable=False, server_default="0"),
    UniqueConstraint("user_id", "kind", "match_id"),
    sqlite_autoincrement=True,
)
Index("telegram_due", outbox.c.due)
Index("telegram_team", outbox.c.team_id)


class Cooldown(Exception):
    def __init__(self, seconds: int):
        self.seconds = seconds


class Message(NamedTuple):
    chat_id: int
    team_id: int
    text: str


def _outcome(state: State) -> str | None:
    if not state.ready:
        return None
    if state.meetingNeeded is False:
        return "skip"
    if state.team.forced and (
        len(state.members) < 2 or any(m.remaining for m in state.members)
    ):
        return "early"
    return "meet"


def initialize(db: Connection) -> None:
    from . import storage

    metadata.create_all(db)
    if not db.info.get("telegram_bot"):
        # A later reactivation should not replay old calls to vote.
        db.execute(delete(outbox))
        db.execute(delete(progress))
        return
    teams = storage.teams.c
    existing = select(teams.id, teams.owner_id).where(
        teams.owner_id.is_not(None), teams.id.not_in(select(progress.c.team_id))
    )
    # Seed results from before the bot was enabled without announcing them.
    for team_id, owner in db.execute(existing).all():
        state = storage._state(db, storage.Viewer(owner, team_id))
        _mark(db, team_id, outcome=_outcome(state))


def unsubscribe(db: Connection, user_id: int) -> None:
    db.execute(delete(outbox).where(outbox.c.user_id == user_id))


def _enqueue(db, team, kind, recipients, delay=0, **details) -> int:
    from .storage import telegram_profiles

    profile = telegram_profiles.c
    now = int(time())
    # A manual reminder and the automatic card digest share one queue entry.
    # A reminder replaces an unsent digest and already covers any later cards.
    reminder = kind == "voting" and details["first_card"] is None
    recipients = select(profile.user_id, profile.voting_notified_until).where(
        profile.team_id == team.id,
        profile.user_id.in_(recipients),
        profile.enabled.is_(True),
    )
    if reminder:
        recipients = recipients.where(profile.voting_notified_until <= now)
    jobs = [
        {"user_id": uid, "due": max(now + delay, until if kind == "voting" else 0)}
        for uid, until in db.execute(recipients)
    ]
    if not jobs:
        return 0
    job = insert(outbox).values(
        team_id=team.id, round_number=team.round, kind=kind, **details
    )
    # Keep the first deadline for a burst. Preserve new events arriving while
    # a request is in flight by resetting the attempt marker.
    replace = outbox.c.attempts > 0
    if reminder:
        replace = (outbox.c.attempts == 0) & outbox.c.first_card.is_not(None)
    result = db.execute(
        job.on_conflict_do_update(
            set_={"attempts": 0, "due": job.excluded.due, **details}, where=replace
        ),
        jobs,
    )
    return result.rowcount


def after_write(
    db: Connection, state: State, *, event: str, match_id: int | None = None
) -> None:
    team = state.team
    members = [m.id for m in state.members]
    pending = delete(outbox).where(outbox.c.team_id == team.id)
    scope = progress.c.team_id == team.id
    if event == "round":
        from .storage import telegram_profiles

        db.execute(pending)
        db.execute(delete(progress).where(scope))
        db.execute(
            update(telegram_profiles)
            .where(telegram_profiles.c.team_id == team.id)
            .values(voting_notified_until=0)
        )
        _enqueue(db, team, "round", members)
        return
    if event == "card":
        card = state.cards[-1]
        others = [user_id for user_id in members if user_id != card.authorId]
        _enqueue(db, team, "voting", others, delay=30, first_card=card.id)
    if match_id is not None:
        author = next(c.authorId for c in state.cards if c.id == match_id)
        if author in members:
            _enqueue(db, team, "match", [author], delay=MATCH_WINDOW, match_id=match_id)

    outcome = _outcome(state)
    if outcome is None:
        if event in ("card", "join", "remove"):
            db.execute(pending.where(outbox.c.kind == "results"))
            db.execute(update(progress).where(scope).values(outcome=None))
        return
    previous = db.scalar(select(progress.c.outcome).where(scope))
    if previous != outcome:
        db.execute(pending.where(outbox.c.kind == "voting"))
        _mark(db, team.id, outcome=outcome)
        _enqueue(
            db, team, "results", members, delay=15 if previous else 0, previous=previous
        )


def _mark(db, team_id, **values):
    db.execute(
        insert(progress)
        .values(team_id=team_id, **values)
        .on_conflict_do_update(index_elements=["team_id"], set_=values)
    )


def remind(db: Connection, state: State) -> int:
    team = state.team
    recipients = [m.id for m in state.members if m.remaining and m.id != team.ownerId]
    if state.ready or not recipients:
        return 0
    until = db.scalar(
        select(progress.c.remind_after).where(progress.c.team_id == team.id)
    )
    now = int(time())
    if until and now < until:
        raise Cooldown(until - now)
    count = _enqueue(db, team, "voting", recipients, first_card=None)
    if count:
        _mark(db, team.id, remind_after=now + 600)
    return count


def _quantity(count: int, one: str, few: str, many: str) -> str:
    word = many
    if not 11 <= count % 100 <= 14:
        if count % 10 == 1:
            word = one
        elif count % 10 in (2, 3, 4):
            word = few
    return f"{count} {word}"


def _batch(db, job):
    if job.kind != "match":
        return [job]
    # Each first like has its own deadline. Include later likes from the
    # first 30 seconds, even if their individual deadlines haven't passed.
    # On retry, keep only the jobs rescheduled together.
    end = job.due if job.attempts else job.due + MATCH_WINDOW
    return db.execute(
        select(outbox).where(
            outbox.c.kind == "match",
            outbox.c.user_id == job.user_id,
            outbox.c.team_id == job.team_id,
            outbox.c.round_number == job.round_number,
            outbox.c.attempts == job.attempts,
            outbox.c.due.between(job.due, end),
        )
    ).all()


def _text(db, batch, state) -> str | None:
    from .storage import cards, votes

    job = batch[0]
    if job.kind == "match":
        liked = (
            select(votes.c.card_id)
            .where(votes.c.card_id == cards.c.id, votes.c.choice == "like")
            .exists()
        )
        count = db.scalar(
            select(func.count(cards.c.id)).where(
                cards.c.id.in_([item.match_id for item in batch]),
                cards.c.author_id == job.user_id,
                cards.c.team_id == job.team_id,
                cards.c.round_number == job.round_number,
                (cards.c.former_likes > 0) | liked,
            )
        )
        if count > 1:
            return f"У вас {_quantity(count, 'мэтч', 'мэтча', 'мэтчей')}!"
        return "У вас мэтч! Вашу карточку поддержали." if count else None
    if job.kind == "results":
        outcome = _outcome(state)
        if not outcome or outcome == job.previous:
            return None
        if outcome == "early":
            return "Итоги открыты досрочно. На доске видны текущие результаты."
        if outcome == "skip":
            return "Созвон можно пропустить. Итоги голосования готовы."
        supported = [c.category for c in state.cards if c.likes]
        topics = []
        if problems := supported.count("problem"):
            topics.append(_quantity(problems, "проблема", "проблемы", "проблем"))
        if ideas := supported.count("idea"):
            topics.append(_quantity(ideas, "идея", "идеи", "идей"))
        return "Итоги готовы. Для обсуждения на ретро — " + " и ".join(topics) + "."
    if state.ready:
        return None
    if job.kind == "round":
        return f"Начался раунд {job.round_number}. Добавьте карточку на доску."
    remaining = [c for c in state.cards if c.authorId != job.user_id and c.vote is None]
    if not remaining:
        return None
    if job.first_card is not None:
        new = sum(c.id >= job.first_card for c in remaining)
        if not new:
            return None
        title = "В колоде новая карточка." if new == 1 else "В колоде новые карточки."
    else:
        title = "Команда ждёт вашего голоса."
    count = _quantity(len(remaining), "карточку", "карточки", "карточек")
    return f"{title} Вам осталось оценить {count}."


def _message(db, batch) -> Message | None:
    from . import storage

    job = batch[0]
    profiles = storage.telegram_profiles
    users = storage.users
    chat_id = db.scalar(
        select(profiles.c.telegram_id)
        .join(users, users.c.id == profiles.c.user_id)
        .where(
            users.c.team_id == job.team_id,
            profiles.c.team_id == job.team_id,
            profiles.c.user_id == job.user_id,
            profiles.c.enabled.is_(True),
        )
    )
    if chat_id:
        state = storage._state(db, storage.Viewer(job.user_id, job.team_id))
        if state.team.round == job.round_number and (text := _text(db, batch, state)):
            return Message(chat_id, job.team_id, text)
    return None


def _send(token: str, bot_username: str, message: Message) -> int | None:
    button = {
        "text": "Открыть доску",
        "url": f"https://t.me/{bot_username}?startapp=team_{message.team_id}",
    }
    try:
        bot_api.send_message(token, message.chat_id, message.text, [button])
    except bot_api.RetryAfter as error:
        return error.seconds
    return None


def dispatch_one(store: "SQLiteBoard", token: str, bot_username: str) -> bool:
    from .storage import _record

    with store.transaction(write=True) as db:
        now = int(time())
        job = db.execute(
            select(outbox)
            .where(outbox.c.due <= now)
            .order_by(outbox.c.due, outbox.c.id)
            .limit(1)
        ).first()
        if not job:
            return False
        batch = _batch(db, job)
        key = outbox.c.id.in_([item.id for item in batch])
        message = _message(db, batch)
        if not message or job.attempts >= 4:
            db.execute(delete(outbox).where(key))
            return True
        # Release SQLite before touching the network. A crash expires the lease.
        db.execute(
            update(outbox).where(key).values(attempts=job.attempts + 1, due=now + 60)
        )
    rejected = None
    try:
        retry = _send(token, bot_username, message)
    except bot_api.Rejected as error:
        rejected = error.status
        retry = None
    except (OSError, HTTPException):
        retry = 5
    with store.transaction(write=True) as db:
        # Telegram may have accepted the message even if the job was superseded.
        if retry is None and rejected is None:
            _record(db, "tg_sent")
        # A concurrent opt-out, new round or new batch supersedes this attempt.
        claimed = key & (outbox.c.attempts == job.attempts + 1)
        if retry and job.attempts < 3:
            due = int(time()) + max(retry, 5 * 2**job.attempts)
            db.execute(update(outbox).where(claimed).values(due=due))
        elif db.execute(delete(outbox).where(claimed)).rowcount and not retry:
            _finish(db, job, message, rejected)
    return True


def _finish(db, job, message, rejected):
    from .storage import telegram_profiles

    profile = update(telegram_profiles).where(
        telegram_profiles.c.user_id == job.user_id,
        telegram_profiles.c.team_id == job.team_id,
        telegram_profiles.c.telegram_id == message.chat_id,
    )
    if rejected == 403:
        if db.execute(profile.values(enabled=False)).rowcount:
            unsubscribe(db, job.user_id)
    elif not rejected and job.kind == "voting":
        db.execute(profile.values(voting_notified_until=int(time()) + 60))


async def run(store: "SQLiteBoard", token: str, bot_username: str) -> None:
    while True:
        delivery = asyncio.create_task(
            asyncio.to_thread(dispatch_one, store, token, bot_username)
        )
        try:
            processed = await asyncio.shield(delivery)
        except asyncio.CancelledError:
            # The lifespan closes SQLite immediately after this task exits.
            # Let the in-flight thread finish recording its delivery first.
            await asyncio.gather(delivery, return_exceptions=True)
            raise
        except (SQLAlchemyError, HTTPException, OSError, ValueError):
            # URLs in transport exceptions can contain the bot token.
            logging.getLogger(__name__).warning("Telegram delivery interrupted")
            processed = False
        await asyncio.sleep(0.1 if processed else 5)
