"""Telegram browser login against a local issuer key and a disposable board."""

import os
import secrets
from time import monotonic
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from test_telegram_profiles import BOT_TOKEN, post, signed_data, state
from test_web_login import ACCOUNT, CLIENT, id_token

from backend import notifications, web_login
from backend.main import create_app

SITE = "https://board.example.org"
OLD_SITE = "https://old.example.org"
BEGIN = "/api/telegram/web/begin"
VERIFY = "/api/telegram/web/verify"
RESTORE = "/api/telegram/web/restore"


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RETRO_PUBLIC_URL", SITE)
    monkeypatch.setenv("RETRO_LEGACY_URL", OLD_SITE)
    monkeypatch.setenv("RETRO_STATS_KEY", secrets.token_urlsafe(32))
    monkeypatch.setenv(BOT_TOKEN, f"{CLIENT}:{secrets.token_urlsafe(32)}")
    monkeypatch.setenv("RETRO_TELEGRAM_POLLING", "0")
    monkeypatch.setattr(notifications, "run", AsyncMock())
    return create_app(tmp_path / "web.db")


def browser(app, origin=SITE, *, embedded=False):
    headers = {"Origin": origin}
    if embedded:
        headers["X-Retro-Embed"] = "telegram"
    return TestClient(app, base_url=origin, headers=headers)


def verify(client, key, account=ACCOUNT):
    challenge = client.post(BEGIN, json={}).raise_for_status()
    assert challenge.json()["clientId"] == CLIENT
    token = id_token(key, challenge.json()["nonce"], account)
    response = client.post(VERIFY, json={"idToken": token}).raise_for_status()
    assert response.headers["cache-control"] == "no-store"
    assert token not in response.text
    data = response.json()
    assert data["name"] == "Луна" and data["avatar"] is None
    assert data["ticket"] and data["expiresIn"] == web_login.TTL
    return data


def test_mini_app_owner_can_choose_the_same_profile_in_the_browser(app, key):
    with (
        browser(app, embedded=True) as mini,
        browser(app) as colleague,
        browser(app) as web,
    ):
        data = signed_data(ACCOUNT)
        team = post(mini, "teams", teamName="Север", name="Аня", initData=data)["team"]
        post(mini, "telegram/notifications", initData=data, enabled=True)
        post(colleague, "join", code=team["code"], name="Боря")
        card = post(colleague, "cards", text="Тема")["cards"][0]
        mini.put(
            f"/api/cards/{card['id']}/vote", json={"vote": "like"}
        ).raise_for_status()
        other = post(
            colleague, "teams", teamName="Юг", name="Аня", initData=signed_data(2)
        )

        result = verify(web, key)
        assert result["profiles"] == [
            {
                "teamId": team["id"],
                "teamName": "Север",
                "name": "Аня",
                "round": 1,
                "remaining": 0,
            }
        ]
        assert state(web)["me"] is None
        denied = {"ticket": result["ticket"], "teamId": other["team"]["id"]}
        assert web.post(RESTORE, json=denied).status_code == 403
        payload = {"ticket": result["ticket"], "teamId": team["id"]}
        restored = web.post(RESTORE, json=payload).raise_for_status().json()
        before = state(mini)
        for field in ("me", "team", "members", "cards"):
            assert restored[field] == before[field]
        assert restored["me"]["id"] == team["ownerId"]
        assert restored["telegram"]["webLogin"]
        assert restored["telegram"]["enabled"]
        assert web.post(RESTORE, json=payload).status_code == 401
        assert post(web, "rounds", round=1)["team"]["round"] == 2
        assert state(mini)["team"]["round"] == 2
        post(mini, "telegram/unlink")
        assert state(web)["me"] is None


def test_web_create_and_join_return_to_same_profiles_without_opt_in(app, key):
    with (
        browser(app) as owner,
        browser(app) as guest,
        browser(app, embedded=True) as mini,
    ):
        first = verify(owner, key)
        assert first["profiles"] == []
        form = {"teamName": "Юг", "name": "Аня", "webTicket": first["ticket"]}
        created = post(owner, "teams", **form)
        team = created["team"]
        assert created["telegram"]["linked"] and not created["telegram"]["enabled"]
        assert owner.post("/api/teams", json=form).status_code == 401
        restored = post(
            mini, "telegram/restore", initData=signed_data(ACCOUNT), teamId=team["id"]
        )
        assert restored["me"] == created["me"]

        ticket = verify(guest, key, 2)["ticket"]
        invite = {"code": team["code"], "name": "Аня", "webTicket": ticket}
        assert guest.post("/api/join", json=invite).status_code == 409
        invite["name"] = "Боря"
        joined = post(guest, "join", **invite)
        assert joined["telegram"]["linked"] and not joined["telegram"]["enabled"]
        totals = post(owner, "stats", key=os.environ["RETRO_STATS_KEY"])["totals"]
        assert totals["tg_links"] == 2
        assert totals["tg_teams"] == totals["tg_members"] == 0
        assert (
            guest.post(
                "/api/telegram/notifications", json={"enabled": True}
            ).status_code
            == 401
        )
        assert guest.post("/api/join", json=invite).status_code == 401
        assert guest.post("/api/rounds", json={"round": 1}).status_code == 403
        with browser(app) as desktop:
            ticket = verify(desktop, key, 2)["ticket"]
            restored = post(
                desktop, "join", code=team["code"], name="Аня", webTicket=ticket
            )
            assert restored["me"] == joined["me"]
        mobile = post(
            mini, "join", code=team["code"], name="Иное имя", initData=signed_data(2)
        )
        assert mobile["me"] == joined["me"]
        assert len(state(owner)["members"]) == 2


def test_web_confirmation_is_browser_bound_and_cannot_be_replayed(app, key):
    with browser(app) as client, browser(app) as other:
        challenge = client.post(BEGIN, json={}).raise_for_status()
        (cookie,) = challenge.cookies.jar
        assert cookie.name == "__Host-retro_web_login" and cookie.path == "/"
        assert cookie.secure and cookie.has_nonstandard_attr("HttpOnly")
        assert cookie.get_nonstandard_attr("SameSite").lower() == "strict"
        assert not cookie.domain_specified
        token = id_token(key, challenge.json()["nonce"])
        payload = {"idToken": token}
        assert other.post(VERIFY, json=payload).status_code == 401
        ticket = client.post(VERIFY, json=payload).raise_for_status().json()["ticket"]
        assert client.post(VERIFY, json=payload).status_code == 401
        form = {"teamName": "Маяк", "name": "Луна", "webTicket": ticket}
        assert other.post("/api/teams", json=form).status_code == 401
        assert state(other)["me"] is None


def test_logout_invalidates_unfinished_web_login(app, key):
    with browser(app) as web:
        original = post(web, "teams", teamName="Маяк", name="Аня")
        ticket = verify(web, key)["ticket"]
        cookie = "__Host-retro_web_login"
        previous = web.cookies.get(cookie)
        assert previous
        assert post(web, "logout")["me"] is None
        assert cookie not in web.cookies
        result = web.post(
            "/api/join",
            headers={"Cookie": f"{cookie}={previous}"},
            json={
                "name": "Луна",
                "code": original["team"]["code"],
                "webTicket": ticket,
            },
        )
        assert result.status_code == 401
        assert state(web)["me"] is None


def test_bad_or_expired_web_ticket_cannot_fall_back_to_nickname(app, key, monkeypatch):
    with browser(app) as web, browser(app) as owner:
        original = post(web, "teams", teamName="Юг", name="Аня")
        team = post(owner, "teams", teamName="Север", name="Боря")["team"]
        invite = {"code": team["code"], "name": "Луна"}
        auth = verify(web, key)
        ticket = auth["ticket"]
        for value in (None, "invalid"):
            response = web.post("/api/join", json={**invite, "webTicket": value})
            assert response.status_code == 401
        mixed = {**invite, "webTicket": ticket, "initData": signed_data(2)}
        assert web.post("/api/join", json=mixed).status_code == 401
        monkeypatch.setattr(
            web_login, "monotonic", lambda: monotonic() + auth["expiresIn"] + 1
        )
        assert (
            web.post("/api/join", json={**invite, "webTicket": ticket}).status_code
            == 401
        )
        assert state(web)["me"] == original["me"]
        assert len(state(owner)["members"]) == 1


def test_web_login_requires_https_bot_and_same_origin_browser(
    app, tmp_path, monkeypatch
):
    with browser(app) as client, browser(app, embedded=True) as embedded:
        assert state(client)["telegram"]["webLogin"]
        for origin in (OLD_SITE, "https://other.example.org"):
            assert (
                client.post(BEGIN, headers={"Origin": origin}, json={}).status_code
                == 403
            )
        del client.headers["origin"]
        assert client.post(BEGIN, json={}).status_code == 403
        assert embedded.post(BEGIN, json={}).status_code == 403
    with browser(app, OLD_SITE) as legacy:
        assert legacy.post(BEGIN, json={}).status_code == 404
        assert post(legacy, "teams", teamName="Юг", name="Аня")["me"]
    local = "http://127.0.0.1:8080"
    monkeypatch.delenv("RETRO_LEGACY_URL")
    monkeypatch.setenv("RETRO_PUBLIC_URL", local)
    with browser(create_app(tmp_path / "local.db"), local) as client:
        assert client.post(BEGIN, json={}).status_code == 404
    monkeypatch.setenv("RETRO_PUBLIC_URL", SITE)
    monkeypatch.delenv(BOT_TOKEN)
    with browser(create_app(tmp_path / "no-bot.db")) as client:
        assert client.post(BEGIN, json={}).status_code == 404
