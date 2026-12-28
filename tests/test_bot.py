import asyncio
import json
from unittest.mock import AsyncMock, Mock

import pytest

from backend import bot, bot_api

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

    def run(*replies):
        http.getresponse.side_effect = [*replies, asyncio.CancelledError()]
        with pytest.raises(asyncio.CancelledError):
            asyncio.run(bot.run(TOKEN, BOT))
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
