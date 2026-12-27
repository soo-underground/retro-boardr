import hmac
import json
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from time import time
from unittest.mock import AsyncMock
from urllib.parse import urlencode

import pytest
from fastapi.testclient import TestClient

from backend import notifications, telegram
from backend.main import create_app

BOT_TOKEN = "RETRO_TELEGRAM_BOT_TOKEN"
UNLINKED = {"bot": "retro_bordr_bot", "linked": False, "enabled": False}
LINKED = {**UNLINKED, "linked": True}
SUBSCRIBED = {**LINKED, "enabled": True}


@pytest.fixture
def app(monkeypatch, tmp_path):
    monkeypatch.setenv(BOT_TOKEN, f"123456:{secrets.token_urlsafe(32)}")
    monkeypatch.setenv("RETRO_STATS_KEY", secrets.token_urlsafe(32))
    monkeypatch.delenv("RETRO_TELEGRAM_BOT_USERNAME", raising=False)
    monkeypatch.delenv("RETRO_TELEGRAM_PER_MINUTE", raising=False)
    monkeypatch.setattr(notifications, "run", AsyncMock())
    return create_app(tmp_path / "test.db")


def browser(app):
    return TestClient(
        app,
        base_url="http://127.0.0.1:8000",
        client=("127.0.0.1", 50000),
        headers={"Origin": "http://127.0.0.1:5173"},
    )


def signed_data(user_id=8_000_000_001, *, offset=0, photo=None):
    user = {"id": user_id, "first_name": "Искра & Облако"}
    if photo is not None:
        user["photo_url"] = photo
    fields = {
        "user": json.dumps(user, ensure_ascii=False),
        "query_id": "test+query=",
        "auth_date": str(int(time()) + offset),
    }
    check = (
        f"auth_date={fields['auth_date']}\nquery_id=test+query=\nuser={fields['user']}"
    )
    secret = hmac.digest(b"WebAppData", os.environ[BOT_TOKEN].encode(), "sha256")
    fields["hash"] = hmac.digest(secret, check.encode(), "sha256").hex()
    return urlencode(fields)


def post(client, endpoint, **payload):
    return client.post("/api/" + endpoint, json=payload).raise_for_status().json()


def state(client):
    return client.get("/api/state").raise_for_status().json()


def test_without_bot_team_login_still_works_and_telegram_is_unavailable(
    tmp_path, monkeypatch
):
    monkeypatch.delenv(BOT_TOKEN, raising=False)
    with browser(create_app(tmp_path / "test.db")) as client:
        assert state(client)["telegram"] is None
        assert post(client, "teams", teamName="Маяк", name="Аня")["telegram"] is None
        assert client.post("/api/telegram/code", json={}).status_code == 404
        response = client.post("/api/telegram/profiles", json={"initData": "test"})
        assert response.status_code == 404


def test_signed_launch_alone_cannot_manage_membership_or_notify_the_team(app):
    with browser(app) as guest:
        for action, payload in (
            ("code", {}),
            ("link", {"initData": signed_data()}),
            ("unlink", {}),
            ("notifications", {"enabled": True, "initData": signed_data()}),
            ("remind", {"round": 1}),
        ):
            response = guest.post("/api/telegram/" + action, json=payload)
            assert response.status_code == 401
        assert state(guest)["me"] is None


def test_signed_launch_is_required_even_with_a_team_session_and_telegram_header(app):
    with browser(app) as client:
        client.headers["X-Retro-Client"] = "telegram"
        assert state(client)["telegram"] == UNLINKED
        assert (
            post(client, "teams", teamName="Маяк", name="Аня")["telegram"] == UNLINKED
        )
        for invalid in (
            signed_data().replace("8000000001", "8000000002"),
            signed_data(offset=-601),
            signed_data(offset=60),
            signed_data() + "&query_id=test%2Bquery%3D",
            signed_data(user_id=True),
            "user=%7B%7D",
        ):
            for action in ("profiles", "link"):
                response = client.post(
                    "/api/telegram/" + action, json={"initData": invalid}
                )
                assert response.status_code == 401
        assert state(client)["telegram"] == UNLINKED


def test_profiles_only_return_safe_telegram_avatars(app):
    allowed = (
        "https://t.me/i/userpic/320/sample.jpg",
        "https://cdn4.telesco.pe/file/sample.jpg",
        "https://cdn4.telesco.pe/file/sample==",
    )
    with browser(app) as guest:
        for photo in (
            *allowed,
            None,
            "http://t.me/i/userpic/320/sample.jpg",
            "https://t.me.example.org/i/userpic/320/sample.jpg",
            "https://t.me@example.org/i/userpic/320/sample.jpg",
            "https://t.me/i/userpic/../../other.jpg",
        ):
            result = post(guest, "telegram/profiles", initData=signed_data(photo=photo))
            assert result == {
                "profiles": [],
                "avatar": photo if photo in allowed else None,
            }
        assert not guest.cookies


def test_profiles_are_scoped_to_the_signer_and_restore_the_chosen_team(app):
    with browser(app) as owner, browser(app) as other, browser(app) as phone:
        data = signed_data()
        north = post(owner, "teams", teamName="Север", name="Аня")["team"]
        south = post(other, "teams", teamName="Юг", name="Боря")["team"]
        post(owner, "telegram/link", initData=data)
        post(other, "telegram/link", initData=data)
        assert (
            post(phone, "telegram/profiles", initData=signed_data(2))["profiles"] == []
        )
        profiles = post(phone, "telegram/profiles", initData=data)["profiles"]
        assert sorted(profiles, key=lambda p: p["teamId"]) == [
            {"teamId": north["id"], "teamName": "Север", "name": "Аня"},
            {"teamId": south["id"], "teamName": "Юг", "name": "Боря"},
        ]
        assert state(phone)["me"] is None
        for team in (north, south):
            result = post(phone, "telegram/restore", initData=data, teamId=team["id"])
            assert result["me"]["id"] == team["ownerId"]
            assert state(phone)["team"]["id"] == team["id"]
            assert result["telegram"] == LINKED
        denied = phone.post(
            "/api/telegram/restore",
            json={"initData": signed_data(2), "teamId": north["id"]},
        )
        assert denied.status_code == 403
        assert state(phone)["team"]["id"] == south["id"]
        assert post(phone, "rounds", round=1)["team"]["round"] == 2
        assert state(other)["team"]["round"] == 2
        assert state(owner)["team"]["round"] == 1


def test_link_is_private_and_neither_side_can_replace_an_existing_link(app):
    with browser(app) as owner, browser(app) as member:
        team = post(owner, "teams", teamName="Маяк", name="Аня")["team"]
        post(member, "join", code=team["code"], name="Боря")
        assert (
            post(owner, "telegram/link", initData=signed_data())["telegram"] == LINKED
        )
        assert state(member)["telegram"] == UNLINKED
        for client, data in ((member, signed_data()), (owner, signed_data(2))):
            conflict = client.post("/api/telegram/link", json={"initData": data})
            assert conflict.status_code == 409
        assert state(owner)["telegram"] == LINKED
        assert state(member)["telegram"] == UNLINKED
        assert all(
            set(m) == {"id", "name", "remaining"} for m in state(member)["members"]
        )


def test_removing_member_revokes_access_even_if_name_is_reused(app):
    with browser(app) as owner, browser(app) as member, browser(app) as phone:
        team = post(owner, "teams", teamName="Маяк", name="Аня")["team"]
        me = post(member, "join", code=team["code"], name="Боря")["me"]
        data = signed_data()
        post(member, "telegram/link", initData=data)
        restore = {"initData": data, "teamId": team["id"]}
        assert post(phone, "telegram/restore", **restore)["me"] == me
        assert phone.post("/api/rounds", json={"round": 1}).status_code == 403
        updated = post(owner, f"members/{me['id']}/remove")
        assert state(phone)["me"] is None
        new = post(member, "join", code=updated["team"]["code"], name=me["name"])
        assert new["telegram"] == UNLINKED
        assert post(phone, "telegram/profiles", initData=data)["profiles"] == []
        assert phone.post("/api/telegram/restore", json=restore).status_code == 403


def test_code_works_once_and_unlink_revokes_both_kinds_of_telegram_session(app):
    with browser(app) as owner, browser(app) as phone, browser(app) as tablet:
        data = signed_data()
        created = post(owner, "teams", teamName="Маяк", name="Аня")
        ticket = post(owner, "telegram/code")
        assert ticket["expiresIn"] == 300
        assert state(owner)["telegram"] == UNLINKED
        payload = {"initData": data, "code": ticket["code"]}
        linked = post(phone, "telegram/redeem", **payload)
        assert linked["me"] == created["me"]
        assert linked["telegram"] == state(owner)["telegram"] == LINKED
        assert tablet.post("/api/telegram/redeem", json=payload).status_code == 409
        assert state(tablet)["me"] is None
        restore = {"initData": data, "teamId": created["team"]["id"]}
        post(tablet, "telegram/restore", **restore)
        for client in (phone, tablet):
            assert state(client)["me"] == created["me"]

        assert post(owner, "telegram/unlink")["telegram"] == UNLINKED
        for client in (phone, tablet):
            assert state(client)["me"] is None
        assert state(owner)["me"] == created["me"]
        login = {"code": created["team"]["code"], "name": created["me"]["name"]}
        assert phone.post("/api/join", json=login).status_code == 409
        post(owner, "logout")
        assert post(owner, "join", **login)["me"] == created["me"]
        assert post(phone, "telegram/profiles", initData=data)["profiles"] == []
        assert phone.post("/api/telegram/restore", json=restore).status_code == 403


def test_concurrent_redemptions_log_in_only_one_account(app):
    with browser(app) as owner, browser(app) as phone, browser(app) as tablet:
        me = post(owner, "teams", teamName="Маяк", name="Аня")["me"]
        code = post(owner, "telegram/code")["code"]
        barrier = Barrier(2, timeout=5)

        def redeem(client, identity):
            payload = {"initData": signed_data(identity), "code": code}
            barrier.wait()
            return client.post("/api/telegram/redeem", json=payload).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(redeem, (phone, tablet), (1, 2)))
        assert sorted(statuses) == [200, 409]
        for client, status in zip((phone, tablet), statuses):
            assert state(client)["me"] == (me if status == 200 else None)


def test_code_expires_and_is_invalidated_by_logout(app, monkeypatch):
    with browser(app) as owner, browser(app) as phone:
        post(owner, "teams", teamName="Маяк", name="Аня")
        code = post(owner, "telegram/code")["code"]
        wrong = {"initData": signed_data(), "code": code + "A"}
        assert phone.post("/api/telegram/redeem", json=wrong).status_code == 409
        with monkeypatch.context() as clock:
            clock.setattr(telegram, "time", lambda: time() + 301)
            payload = {"initData": signed_data(), "code": code}
            assert phone.post("/api/telegram/redeem", json=payload).status_code == 409
        payload["code"] = post(owner, "telegram/code")["code"]
        assert post(owner, "logout")["telegram"] == UNLINKED
        assert phone.post("/api/telegram/redeem", json=payload).status_code == 409
        assert state(phone)["me"] is None


def test_only_the_linked_account_can_opt_in_and_browser_can_opt_out(app):
    with browser(app) as owner, browser(app) as phone:
        data = signed_data()
        team = post(owner, "teams", teamName="Маяк", name="Аня")["team"]
        code = post(owner, "telegram/code")["code"]
        post(phone, "telegram/redeem", initData=data, code=code)
        endpoint = "/api/telegram/notifications"
        assert owner.post(endpoint, json={"enabled": True}).status_code == 401
        wrong = {"enabled": True, "initData": signed_data(2)}
        assert phone.post(endpoint, json=wrong).status_code == 403
        assert state(phone)["telegram"] == LINKED
        post(phone, "telegram/notifications", enabled=True, initData=data)
        assert state(owner)["telegram"] == SUBSCRIBED
        assert (
            post(owner, "telegram/notifications", enabled=False)["telegram"] == LINKED
        )
        assert state(phone)["telegram"] == LINKED
        assert state(phone)["team"]["id"] == team["id"]


def test_only_owner_can_remind_and_repeated_reminders_are_throttled(app):
    with browser(app) as owner, browser(app) as member:
        team = post(owner, "teams", teamName="Маяк", name="Аня")["team"]
        post(member, "join", code=team["code"], name="Боря")
        data = signed_data()
        post(member, "telegram/link", initData=data)
        post(owner, "cards", text="Тема для обсуждения")
        endpoint = "/api/telegram/remind"
        assert member.post(endpoint, json={"round": 1}).status_code == 403
        assert owner.post(endpoint, json={"round": 2}).status_code == 409
        assert post(owner, "telegram/remind", round=1) == {"queued": 0}
        post(member, "telegram/notifications", enabled=True, initData=data)
        assert state(owner)["telegram"] == UNLINKED
        assert post(owner, "telegram/remind", round=1) == {"queued": 1}
        repeated = owner.post(endpoint, json={"round": 1})
        assert repeated.status_code == 429
        assert 0 < int(repeated.headers["Retry-After"]) <= 600


def test_stats_count_new_links_and_opt_ins_and_one_reminder_per_team_action(app):
    with browser(app) as owner, browser(app) as first, browser(app) as second:
        team = post(owner, "teams", teamName="Маяк", name="Аня")["team"]
        post(first, "join", code=team["code"], name="Боря")
        post(second, "join", code=team["code"], name="Вера")
        post(owner, "cards", text="Тема")
        assert post(owner, "telegram/remind", round=1) == {"queued": 0}
        data = signed_data()
        post(first, "telegram/link", initData=data)
        post(first, "telegram/link", initData=data)
        code = post(second, "telegram/code")["code"]
        post(second, "telegram/redeem", initData=signed_data(2), code=code)
        for enabled in (True, True, False, True):
            post(first, "telegram/notifications", enabled=enabled, initData=data)
        post(second, "telegram/notifications", enabled=True, initData=signed_data(2))
        assert post(owner, "telegram/remind", round=1) == {"queued": 2}
        assert owner.post("/api/telegram/remind", json={"round": 1}).status_code == 429

        stats = post(owner, "stats", key=os.environ["RETRO_STATS_KEY"])
        assert {
            k: v for k, v in stats["totals"].items() if k.startswith("tg_") and v
        } == {
            "tg_links": 2,
            "tg_subscriptions": 3,
            "tg_reminders": 1,
        }
        assert stats["totals"]["tg_sent"] == 0
