import secrets

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app

HOST = "https://board.example.org"
PATH = "/api/invitation"


@pytest.fixture(autouse=True)
def config(monkeypatch):
    monkeypatch.setenv("RETRO_PUBLIC_URL", HOST)
    monkeypatch.delenv("RETRO_TELEGRAM_BOT_TOKEN", raising=False)


def browser(app):
    return TestClient(app, base_url=HOST, headers={"Origin": HOST})


def post(client, route, **body):
    return client.post("/api/" + route, json=body).raise_for_status().json()


def test_preview_only_shows_name_and_does_not_change_guest_or_team_session(tmp_path):
    app = create_app(tmp_path / "test.db")
    with browser(app) as owner, browser(app) as guest, browser(app) as other:
        team = post(owner, "teams", teamName="Север", name="Аня")["team"]
        post(owner, "cards", text="Тема для обсуждения")
        previous = post(other, "teams", teamName="Юг", name="Боря")
        code = team["code"]
        formatted = f"{code[:4]}-{code[4:8]} {code[8:]}".lower()
        for client in (guest, other):
            response = client.post(PATH, json={"code": formatted})
            assert response.status_code == 200
            assert response.json() == {"teamName": "Север"}
            assert response.headers["cache-control"] == "no-store"
            assert not response.cookies
        assert not guest.cookies
        assert guest.get("/api/state").json()["me"] is None
        assert other.get("/api/state").json()["me"] == previous["me"]
        assert len(owner.get("/api/state").json()["members"]) == 1


def test_preview_requires_json_and_the_current_invitation_code(tmp_path):
    app = create_app(tmp_path / "test.db")
    with browser(app) as owner, browser(app) as member:
        team = post(owner, "teams", teamName="Маяк", name="Аня")["team"]
        invite = {"code": team["code"]}
        me = post(member, "join", name="Боря", **invite)["me"]
        updated = post(owner, f"members/{me['id']}/remove")
        assert member.post(PATH, json=invite).status_code == 404
        assert post(member, "invitation", code=updated["team"]["code"]) == {
            "teamName": "Маяк"
        }
        assert member.get(PATH).status_code == 405
        assert member.post(PATH, data=invite).status_code == 415
        assert member.post(PATH, json={**invite, "name": "Боря"}).status_code == 422
        foreign = {"Origin": "https://elsewhere.example.org"}
        assert member.post(PATH, headers=foreign, json=invite).status_code == 403


def test_preview_throttles_invalid_codes_by_ip_without_charging_join(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("RETRO_JOINS_PER_MINUTE", "1")
    app = create_app(tmp_path / "test.db")
    with browser(app) as owner, browser(app) as guest:
        code = post(owner, "teams", teamName="Маяк", name="Аня")["team"]["code"]
        unknown = {"code": secrets.token_hex(8)}
        assert owner.post(PATH, json=unknown).status_code == 404
        denied = guest.post(PATH, json={"code": code})
        assert denied.status_code == 429
        assert int(denied.headers["Retry-After"]) > 0
        assert post(guest, "join", code=code, name="Боря")["me"]["name"] == "Боря"
