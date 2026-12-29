"""Telegram Bot API transport. Never follow redirects or log request paths."""

import json
from http.client import HTTPSConnection
from typing import Literal

POLL_SECONDS = 5


class Rejected(Exception):
    def __init__(self, status: int):
        self.status = status


class RetryAfter(Exception):
    def __init__(self, seconds: int):
        self.seconds = seconds


def _request(
    token: str,
    method: Literal["sendMessage", "getUpdates", "answerCallbackQuery"],
    payload: dict,
) -> bytes:
    connection = HTTPSConnection(
        "api.telegram.org", timeout=5 + payload.get("timeout", 0)
    )
    try:
        connection.request(
            "POST",
            f"/bot{token}/{method}",
            json.dumps(payload),
            {"Content-Type": "application/json"},
        )
        response = connection.getresponse()
        if response.status == 429:
            try:
                delay = json.loads(response.read(4096))["parameters"]["retry_after"]
                delay = max(1, min(int(delay), 86400))
            except (ValueError, KeyError, TypeError, OverflowError):
                delay = 60
            raise RetryAfter(delay)
        if response.status >= 500:
            raise RetryAfter(5)
        if not 200 <= response.status < 300:
            raise Rejected(response.status)
        return response.read(2 * 1024 * 1024) if method == "getUpdates" else b""
    finally:
        connection.close()


def get_updates(token: str, offset: int, *, callbacks: bool = False) -> list[dict]:
    data = _request(
        token,
        "getUpdates",
        {
            "allowed_updates": ["message", "callback_query"]
            if callbacks
            else ["message"],
            "offset": offset,
            "limit": 10,
            "timeout": POLL_SECONDS,
        },
    )
    result = json.loads(data)
    if not (
        isinstance(result, dict)
        and result.get("ok") is True
        and isinstance(result.get("result"), list)
    ):
        raise ValueError("Invalid Telegram updates")
    return result["result"]


def send_message(token: str, chat_id: int, text: str, buttons: list[dict]) -> None:
    payload = {
        "chat_id": chat_id,
        "text": text,
        "link_preview_options": {"is_disabled": True},
    }
    if buttons:
        payload["reply_markup"] = {"inline_keyboard": [[button] for button in buttons]}
    _request(token, "sendMessage", payload)


def answer_callback(token: str, callback_id: str, text: str | None = None) -> None:
    payload = {"callback_query_id": callback_id}
    if text:
        payload["text"] = text
    _request(token, "answerCallbackQuery", payload)
