"""Private Telegram commands. A draft belongs to one chat, profile and round."""

from __future__ import annotations

import asyncio
import logging
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from http.client import HTTPException
from time import monotonic, time

from sqlalchemy.exc import SQLAlchemyError

from . import bot_api, storage
from .domain import Category, validate_card_text

WELCOME = (
    "Ретро уже идёт. А созвон точно нужен?\n\n"
    "Собирайте темы в течение спринта, свайпайте карточки коллег и встречайтесь, "
    "только когда есть что обсудить.\n\n"
    "В retro-boardr можно вернуться в свою команду, войти по коду или создать "
    "новую. В демо уже есть карточки для голосования."
)
CREATE = {"text": "Создать карточку", "callback_data": "card:new"}
CATEGORIES: dict[Category, str] = {
    "good": "Что было хорошо",
    "problem": "Что мешало",
    "idea": "Что хотим улучшить",
}
MULTIPLE = "У вас несколько команд. Откройте нужную доску и создайте карточку там."
DRAFT_TTL = 600
MAX_DRAFTS = 1000
logger = logging.getLogger("uvicorn.bot")


@dataclass
class Draft:
    target: storage.BotTarget
    expires: float
    key: str = field(default_factory=lambda: secrets.token_urlsafe(12))
    text: str | None = field(default=None, repr=False)

    def button(self, action: str, label: str) -> dict:
        return {"text": label, "callback_data": f"card:{self.key}:{action}"}

    def accepts(self, data: str) -> bool:
        prefix, _, action = data.rpartition(":")
        return prefix == f"card:{self.key}" and (
            action == "cancel" or (self.text is not None and action in CATEGORIES)
        )


def _recipient(message: object, sender: object, started: int) -> int | None:
    if not isinstance(message, dict):
        return None
    chat, date = message.get("chat"), message.get("date")
    if (
        isinstance(chat, dict)
        and chat.get("type") == "private"
        and type(chat.get("id")) is int
        and 0 < chat["id"] < 2**63
        and isinstance(sender, dict)
        and sender.get("is_bot") is False
        and type(sender.get("id")) is int
        and sender["id"] == chat["id"]
        and type(date) is int
        and date >= started
    ):
        return chat["id"]
    return None


async def _send(token: str, chat_id: int, text: str, buttons: list[dict]) -> None:
    for _ in range(2):
        try:
            await asyncio.to_thread(bot_api.send_message, token, chat_id, text, buttons)
            return
        except bot_api.RetryAfter as error:
            await asyncio.sleep(error.seconds)
        except bot_api.Rejected as error:
            logger.warning("Telegram reply rejected (HTTP %s)", error.status)
            return
        except (HTTPException, OSError):
            # A lost response can mean the reply was already delivered.
            logger.warning("Telegram reply delivery interrupted")
            return


class Dialogs:
    def __init__(
        self,
        token: str,
        bot_username: str,
        store: storage.SQLiteBoard | None,
        on_change: Callable[[int], Awaitable[None]] | None,
    ):
        self.started = int(time())
        self.token = token
        self.bot = bot_username.lower()
        self.store = store
        self.on_change = on_change
        self.url = f"https://t.me/{bot_username}?startapp"
        self.open = {"text": "Открыть retro-boardr", "url": self.url}
        self.drafts: dict[int, Draft] = {}
        self.limits: dict[int, tuple[float, int]] = {}

    def expire(self) -> None:
        now = monotonic()
        for chat, draft in list(self.drafts.items()):
            if draft.expires <= now:
                del self.drafts[chat]
        for chat, (deadline, _) in list(self.limits.items()):
            if deadline <= now:
                del self.limits[chat]

    async def handle(self, update: dict) -> None:
        self.expire()
        callback = update.get("callback_query")
        if isinstance(callback, dict) and self.store:
            await self._callback(callback)
            return
        message = update.get("message")
        if not isinstance(message, dict) or not isinstance(message.get("text"), str):
            return
        chat = _recipient(message, message.get("from"), self.started)
        if chat is None:
            return

        text = message["text"]
        command = text.partition(" ")[0].lower().removesuffix(f"@{self.bot}")
        if command == "/start":
            self.drafts.pop(chat, None)
            buttons = [
                self.open,
                {"text": "Попробовать одному", "url": self.url + "=demo"},
            ]
            if self.store:
                buttons.append(CREATE)
            await _send(self.token, chat, WELCOME, buttons)
        elif self.store and command == "/card":
            await self._begin(chat)
        elif self.store and command == "/cancel":
            await self._cancel(chat)
        elif chat in self.drafts and not text.startswith("/"):
            await self._text(chat, text)

    async def _begin(self, chat: int) -> None:
        self.drafts.pop(chat, None)
        try:
            target = await asyncio.to_thread(self.store.bot_target, chat)
        except storage.InvalidAction:
            return await _send(self.token, chat, MULTIPLE, [self.open])
        except SQLAlchemyError:
            logger.warning("Telegram profile lookup failed")
            return await _send(
                self.token,
                chat,
                "Не удалось открыть доску. Попробуйте позже.",
                [CREATE],
            )
        if target is None:
            return await _send(
                self.token,
                chat,
                "Сначала войдите в команду или создайте её в Mini App. "
                "Если доска уже есть, привяжите профиль Telegram. Затем отправьте /card.",
                [self.open],
            )
        if len(self.drafts) >= MAX_DRAFTS:
            return await _send(
                self.token,
                chat,
                "Попробуйте чуть позже или откройте доску.",
                [self.open],
            )
        draft = Draft(target, monotonic() + DRAFT_TTL)
        self.drafts[chat] = draft
        await _send(
            self.token,
            chat,
            f"Команда «{target.team_name}», раунд {target.round}.\n"
            "Пришлите текст карточки одним сообщением до 500 символов. "
            "Затем выберите категорию. На это есть 10 минут. Отмена — /cancel.",
            [draft.button("cancel", "Отменить")],
        )

    async def _cancel(self, chat: int) -> None:
        if self.drafts.pop(chat, None):
            await _send(self.token, chat, "Черновик удалён.", [CREATE])

    async def _text(self, chat: int, text: str) -> None:
        draft = self.drafts[chat]
        if draft.text is not None:
            return await _send(
                self.token,
                chat,
                "Выберите категорию выше или отмените через /cancel.",
                [],
            )
        try:
            draft.text = validate_card_text(text)
        except ValueError:
            return await _send(
                self.token,
                chat,
                "Пришлите текст от 1 до 500 символов.",
                [draft.button("cancel", "Отменить")],
            )
        await _send(
            self.token,
            chat,
            f"Выберите категорию. Карточка сразу появится в команде «{draft.target.team_name}».",
            [draft.button(key, label) for key, label in CATEGORIES.items()]
            + [draft.button("cancel", "Отменить")],
        )

    async def _callback(self, query: dict) -> None:
        callback_id, data = query.get("id"), query.get("data")
        if not isinstance(callback_id, str) or not isinstance(data, str):
            return
        # A tap on an older /start greeting is still a new request. Only the
        # per-draft buttons are tied to the current process and draft lifetime.
        new = data == CREATE["callback_data"]
        chat = _recipient(
            query.get("message"), query.get("from"), 1 if new else self.started
        )
        draft = self.drafts.get(chat) if chat else None
        valid = chat is not None and (
            new or (draft is not None and draft.accepts(data))
        )
        try:
            await asyncio.to_thread(
                bot_api.answer_callback,
                self.token,
                callback_id,
                None if valid else "Кнопка устарела. Отправьте /card.",
            )
        except (bot_api.Rejected, bot_api.RetryAfter, HTTPException, OSError):
            logger.warning("Telegram callback acknowledgement failed")
        if not valid or chat is None:
            return
        if new:
            return await self._begin(chat)
        action = data.rpartition(":")[2]
        if action == "cancel":
            return await self._cancel(chat)
        await self._save(chat, action)

    async def _save(self, chat: int, category: Category) -> None:
        deadline, count = self.limits.get(chat, (monotonic() + 60, 0))
        if count >= self.store.limits.cards_per_minute:
            return await _send(
                self.token,
                chat,
                "Слишком много карточек. Выберите категорию ещё раз через минуту.",
                [],
            )
        # Consume before the insert. A duplicate tap or a lost confirmation
        # must never create a second card.
        draft = self.drafts.pop(chat)
        self.limits[chat] = deadline, count + 1
        try:
            await asyncio.to_thread(
                self.store.add_bot_card, chat, draft.target, draft.text, category
            )
        except storage.InvalidAction:
            return await _send(self.token, chat, MULTIPLE, [self.open])
        except (storage.Forbidden, storage.RoundChanged):
            return await _send(
                self.token,
                chat,
                "Команда или раунд изменились. Создайте карточку заново.",
                [self.open, CREATE],
            )
        except storage.CapacityReached as error:
            return await _send(self.token, chat, error.detail, [self.open])
        except SQLAlchemyError:
            logger.warning("Telegram card operation failed")
            return await _send(
                self.token,
                chat,
                "Не удалось подтвердить создание. Проверьте доску.",
                [self.open],
            )
        except ValueError:
            return await _send(
                self.token,
                chat,
                "Проверьте текст и создайте карточку заново.",
                [CREATE],
            )

        team_id = draft.target.team_id
        if self.on_change:
            try:
                await self.on_change(team_id)
            except SQLAlchemyError:
                logger.warning("Telegram board refresh failed")
        await _send(
            self.token,
            chat,
            f"Карточка добавлена в «{CATEGORIES[category]}».",
            [{"text": "Открыть доску", "url": f"{self.url}=team_{team_id}"}, CREATE],
        )


async def run(
    token: str,
    bot_username: str,
    store: storage.SQLiteBoard | None = None,
    on_change: Callable[[int], Awaitable[None]] | None = None,
) -> None:
    dialogs = Dialogs(token, bot_username, store, on_change)
    offset = 0
    connected = False
    while True:
        try:
            updates = await asyncio.to_thread(
                bot_api.get_updates, token, offset, callbacks=store is not None
            )
            if not connected:
                logger.info("Telegram polling connected")
                connected = True
            if not updates:
                dialogs.expire()
            for update in updates:
                number = update.get("update_id") if isinstance(update, dict) else None
                if type(number) is not int:
                    raise ValueError("Invalid Telegram update ID")
                if number < offset:
                    continue
                await dialogs.handle(update)
                offset = number + 1
        except bot_api.RetryAfter as error:
            await asyncio.sleep(error.seconds)
        except bot_api.Rejected as error:
            # A webhook or another poller can cause a 409. Never reset either.
            logger.warning("Telegram getUpdates rejected (HTTP %s)", error.status)
            await asyncio.sleep(60)
        except (HTTPException, OSError, ValueError, RecursionError):
            # Transport and JSON exceptions may contain credentials or user data.
            logger.warning("Telegram polling interrupted")
            await asyncio.sleep(5)
