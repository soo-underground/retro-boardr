"""Telegram browser login against a local issuer key and a disposable board."""

import hmac
import os
import secrets
from hashlib import sha256
from time import monotonic, time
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


def signed_widget(**changes):
    fields = {
        "id": ACCOUNT,
        "auth_date": int(time()),
        "first_name": "Луна & Свет",
        "last_name": "Кот ",
        "username": "demo_cat",
        "photo_url": "https://example.org/cat.png",
        **changes,
    }
    check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    secret = sha256(os.environ[BOT_TOKEN].encode()).digest()
    fields["hash"] = hmac.new(secret, check.encode(), sha256).hexdigest()
    return fields


def begin_widget(client, widget):
    challenge = client.post(BEGIN, json={}).raise_for_status().json()
    return {"widget": widget, "nonce": challenge["nonce"]}


def test_widget_restores_mini_app_member_only_after_verification(app):
    with browser(app, embedded=True) as mini, browser(app) as web:
        original = post(
            mini, "teams", name="Кот", teamName="Лес", initData=signed_data(ACCOUNT)
        )
        proof = begin_widget(web, signed_widget())
        response = web.post(VERIFY, json=proof).raise_for_status()
        assert response.headers["cache-control"] == "no-store"
        assert all(
            value not in response.text
            for value in (proof["widget"]["hash"], "demo_cat", "cat.png")
        )
        confirmed = response.json()
        assert confirmed["name"] == "Луна & Свет Кот"
        assert [p["teamId"] for p in confirmed["profiles"]] == [original["team"]["id"]]
        assert state(web)["me"] is None
        restored = post(
            web,
            "telegram/web/restore",
            ticket=confirmed["ticket"],
            teamId=original["team"]["id"],
        )
        assert restored["me"] == original["me"]
        assert restored["team"] == original["team"]
        assert not restored["telegram"]["enabled"]


def test_widget_confirmation_is_bound_and_single_use_across_restarts(app, tmp_path):
    widget = signed_widget(id=str(ACCOUNT), auth_date=str(int(time())))
    with browser(app) as first, browser(app) as other:
        proof = begin_widget(first, widget)
        assert other.post(VERIFY, json=proof).status_code == 401
        alternate = begin_widget(other, widget)
        assert other.post(VERIFY, json=proof).status_code == 401
        new = begin_widget(first, widget)
        assert first.post(VERIFY, json=proof).status_code == 401
        assert first.post(VERIFY, json=new).status_code == 200
        assert first.post(VERIFY, json=new).status_code == 401
        assert other.post(VERIFY, json=alternate).status_code == 401
    with browser(create_app(tmp_path / "web.db")) as restarted:
        assert (
            restarted.post(VERIFY, json=begin_widget(restarted, widget)).status_code
            == 401
        )


@pytest.mark.parametrize(
    "change",
    [
        {"id": ACCOUNT + 1},
        {"username": "changed"},
        {"first_name": "Иное имя"},
        {"photo_url": "https://example.org/other.png"},
        {"last_name": "Кот"},
        {"hash": "0" * 64},
    ],
)
def test_widget_signature_covers_every_field(app, change):
    with browser(app) as web:
        proof = begin_widget(web, signed_widget())
        altered = {**proof, "widget": {**proof["widget"], **change}}
        denied = web.post(VERIFY, json=altered)
        assert denied.status_code == 401 and "profiles" not in denied.json()
        assert web.post(VERIFY, json=proof).status_code == 200


@pytest.mark.parametrize(
    "changes",
    [
        {"id": 0},
        {"id": 2**52},
        {"id": "00012"},
        {"id": True},
        {"id": 1.0},
        {"first_name": "Искра\nid=1"},
        {"photo_url": {"url": "invalid"}},
        {"username": "a" * 2049},
        {"auth_date": "bad"},
    ],
)
def test_invalid_widget_fields_do_not_grant_access(app, changes):
    with browser(app) as web:
        proof = begin_widget(web, signed_widget(**changes))
        result = web.post(VERIFY, json=proof)
        assert result.status_code in {401, 422}
        assert proof["widget"]["hash"] not in result.text
        assert state(web)["me"] is None


@pytest.mark.parametrize("offset", [-301, -60, 120])
def test_widget_must_be_fresh_and_close_to_the_current_attempt(app, offset):
    with browser(app) as web:
        proof = begin_widget(web, signed_widget(auth_date=int(time()) + offset))
        assert web.post(VERIFY, json=proof).status_code == 401


def test_widget_rejects_mixed_proofs_and_missing_signature_or_nonce(app):
    with browser(app) as web:
        proof = begin_widget(web, signed_widget())
        mixed = {**proof, "idToken": "invalid"}
        assert web.post(VERIFY, json=mixed).status_code == 422
        assert web.post(VERIFY, json={"widget": proof["widget"]}).status_code == 422
        del proof["widget"]["hash"]
        assert web.post(VERIFY, json=proof).status_code == 401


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
