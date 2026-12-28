"""Handle private /start commands without accessing profiles or team data."""

import asyncio
import logging
from http.client import HTTPException
from time import time

from . import bot_api

WELCOME = (
    "Ретро уже идёт. А созвон точно нужен?\n\n"
    "Собирайте темы в течение спринта, свайпайте карточки коллег и встречайтесь, "
    "только когда есть что обсудить.\n\n"
    "В retro-boardr можно вернуться в свою команду, войти по коду или создать "
    "новую. В демо уже есть карточки для голосования."
)
logger = logging.getLogger("uvicorn.bot")


def _recipient(message: object, bot_username: str, started: int) -> int | None:
    if not isinstance(message, dict):
        return None
    chat, sender = message.get("chat"), message.get("from")
    text, date = message.get("text"), message.get("date")
    if not (
        isinstance(chat, dict)
        and chat.get("type") == "private"
        and type(chat.get("id")) is int
        and chat["id"] > 0
        and isinstance(sender, dict)
        and sender.get("is_bot") is False
        and sender.get("id") == chat["id"]
        and isinstance(text, str)
        and type(date) is int
        and date >= started
    ):
        return None
    # Ignore any deep-link payload. Team invitations use startapp in the Mini App.
    command = text.partition(" ")[0].lower()
    if command in ("/start", f"/start@{bot_username.lower()}"):
        return chat["id"]
    return None


async def _welcome(token: str, chat_id: int, buttons: list[dict]) -> None:
    for _ in range(2):
        try:
            await asyncio.to_thread(
                bot_api.send_message, token, chat_id, WELCOME, buttons
            )
            return
        except bot_api.RetryAfter as error:
            await asyncio.sleep(error.seconds)
        except bot_api.Rejected as error:
            logger.warning("Telegram greeting rejected (HTTP %s)", error.status)
            return
        except (HTTPException, OSError):
            # A lost response can mean the greeting was already delivered.
            logger.warning("Telegram greeting delivery interrupted")
            return


async def run(token: str, bot_username: str) -> None:
    started = int(time())
    offset = 0
    connected = False
    url = f"https://t.me/{bot_username}?startapp"
    buttons = [
        {"text": "Открыть retro-boardr", "url": url},
        {"text": "Попробовать одному", "url": url + "=demo"},
    ]
    while True:
        try:
            updates = await asyncio.to_thread(bot_api.get_updates, token, offset)
            if not connected:
                logger.info("Telegram polling connected")
                connected = True
            for update in updates:
                number = update.get("update_id") if isinstance(update, dict) else None
                if type(number) is not int:
                    raise ValueError("Invalid Telegram update ID")
                if number < offset:
                    continue
                chat_id = _recipient(update.get("message"), bot_username, started)
                if chat_id is not None:
                    await _welcome(token, chat_id, buttons)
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
