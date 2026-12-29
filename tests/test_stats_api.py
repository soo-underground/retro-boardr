from secrets import token_urlsafe

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app

HOST = "https://board.example.org"
TELEGRAM = {"X-Retro-Client": "telegram"}


@pytest.fixture(autouse=True)
def public_url(monkeypatch):
    monkeypatch.setenv("RETRO_PUBLIC_URL", HOST)


def client(tmp_path):
    return TestClient(
        create_app(tmp_path / "test.db"), base_url=HOST, headers={"Origin": HOST}
    )


def test_closed_without_key_and_rejects_bad_config(tmp_path, monkeypatch):
    monkeypatch.delenv("RETRO_STATS_KEY", raising=False)
    with client(tmp_path) as api:
        assert api.post("/api/stats", json={"key": ""}).status_code == 404
        assert api.get("/api/stats").status_code == 405
    monkeypatch.setenv("RETRO_STATS_KEY", token_urlsafe(4))
    with pytest.raises(ValueError, match="RETRO_STATS_KEY"):
        create_app(tmp_path / "test.db")


def test_report_is_independent_of_team_login(tmp_path, monkeypatch):
    key = token_urlsafe(32)
    monkeypatch.setenv("RETRO_STATS_KEY", key)
    static = tmp_path / "dist"
    static.mkdir()
    (static / "index.html").write_text("<title>Retro</title>")
    monkeypatch.setenv("RETRO_STATIC_DIR", str(static))
    with client(tmp_path) as api:
        entry = api.get("/stats")
        assert entry.text == "<title>Retro</title>"
        assert entry.headers["x-robots-tag"] == "noindex"
        assert api.post("/api/stats", json={}).status_code == 422
        assert (
            api.post("/api/stats", json={"key": token_urlsafe(32)}).status_code == 401
        )
        board = api.post(
            "/api/teams", json={"teamName": "Солнце", "name": "Аня"}
        ).json()
        cookies = dict(api.cookies)
        denied = api.post("/api/stats", json={"key": board["team"]["code"]})
        assert denied.status_code == 401
        assert board["team"]["code"] not in denied.text
        other = {"Origin": "https://elsewhere.example.org"}
        assert (
            api.post("/api/stats", json={"key": key}, headers=other).status_code == 403
        )
        assert api.post("/api/stats", json={"key": key, "extra": 1}).status_code == 422
        response = api.post("/api/stats", json={"key": key}).raise_for_status()
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["totals"]["teams"] == 1
        assert all(
            value not in response.text
            for value in (board["team"]["code"], "Солнце", "Аня", key)
        )
        assert not response.cookies and dict(api.cookies) == cookies
        assert api.get("/api/state").json() == board
        assert api.post("/api/stats", json={"key": ""}).status_code == 401


def test_only_public_events_can_be_counted_from_browser(tmp_path, monkeypatch):
    key = token_urlsafe(32)
    monkeypatch.setenv("RETRO_STATS_KEY", key)
    with client(tmp_path) as api:
        path = "/api/page-event"
        for event in ("landing", "demo_started", "demo_finished"):
            assert api.post(path, json={"event": event}).status_code == 204
        for invalid in ({"event": "teams"}, {"event": "landing", "text": "Тема"}):
            assert api.post(path, json=invalid).status_code == 422
        assert not api.cookies
        report = api.post("/api/stats", json={"key": key}).json()
        assert sum(report["totals"].values()) == 3
        assert report["totals"]["demo_finished"] == 1
        assert report["totals"]["teams"] == 0


def test_owner_and_public_counters_have_separate_rate_limits(tmp_path, monkeypatch):
    key = token_urlsafe(32)
    monkeypatch.setenv("RETRO_STATS_KEY", key)
    monkeypatch.setenv("RETRO_STATS_PER_MINUTE", "1")
    monkeypatch.setenv("RETRO_EVENTS_PER_MINUTE", "1")
    with client(tmp_path) as api:
        path = "/api/page-event"
        assert api.post(path, json={"event": "landing"}).status_code == 204
        assert api.post(path, json={"event": "landing"}).status_code == 429
        assert (
            api.post("/api/stats", json={"key": token_urlsafe(32)}).status_code == 401
        )
        denied = api.post("/api/stats", json={"key": key})
        assert denied.status_code == 429 and "retry-after" in denied.headers
        assert api.get("/api/state").is_success


def test_telegram_opens_and_demo_are_anonymous_subsets(tmp_path, monkeypatch):
    key = token_urlsafe(32)
    monkeypatch.setenv("RETRO_STATS_KEY", key)
    with client(tmp_path) as api:
        path = "/api/page-event"
        for event in ("tg_open", "tg_invite"):
            assert api.post(path, json={"event": event}).status_code == 422
        for invalid in (
            {"event": "tg_invite", "code": "private"},
            {"event": "tg_teams"},
            {"event": "tg_members"},
            {"event": "tg_demo_finished"},
        ):
            assert api.post(path, headers=TELEGRAM, json=invalid).status_code == 422
        for event in ("tg_open", "tg_invite", "demo_started", "demo_finished"):
            assert (
                api.post(path, headers=TELEGRAM, json={"event": event}).status_code
                == 204
            )
        assert api.post(path, json={"event": "demo_started"}).status_code == 204
        assert not api.cookies
        report = api.post("/api/stats", json={"key": key}).raise_for_status().json()
        assert {k: v for k, v in report["totals"].items() if v} == {
            "tg_opens": 2,
            "tg_invites": 1,
            "demo_started": 2,
            "tg_demo_started": 1,
            "demo_finished": 1,
            "tg_demo_finished": 1,
        }


def test_telegram_only_counts_successful_new_teams_and_members(tmp_path, monkeypatch):
    key = token_urlsafe(32)
    monkeypatch.setenv("RETRO_STATS_KEY", key)
    monkeypatch.setenv("RETRO_MAX_TEAMS", "2")
    with client(tmp_path) as api:
        payload = {"teamName": "Маяк", "name": "Аня"}
        team = (
            api.post("/api/teams", headers=TELEGRAM, json=payload)
            .raise_for_status()
            .json()["team"]
        )
        api.post("/api/teams", json=payload).raise_for_status()
        assert api.post("/api/teams", headers=TELEGRAM, json=payload).status_code == 409
        api.cookies.clear()
        guest = {"code": team["code"], "name": "Макс"}
        taken = {**guest, "name": "Аня"}
        assert api.post("/api/join", headers=TELEGRAM, json=taken).status_code == 409
        api.post("/api/join", headers=TELEGRAM, json=guest).raise_for_status()
        api.post("/api/logout", json={}).raise_for_status()
        api.post("/api/join", headers=TELEGRAM, json=guest).raise_for_status()
        api.post("/api/join", json={**guest, "name": "Оля"}).raise_for_status()
        api.post(
            "/api/join", headers=TELEGRAM, json={**guest, "name": "Лев"}
        ).raise_for_status()
        report = api.post("/api/stats", json={"key": key}).raise_for_status().json()
        assert {k: v for k, v in report["totals"].items() if v} == {
            "teams": 2,
            "joined": 1,
            "members": 3,
            "tg_teams": 1,
            "tg_members": 2,
        }


def test_anonymous_steps_invites_and_replays(tmp_path, monkeypatch):
    key = token_urlsafe(32)
    monkeypatch.setenv("RETRO_STATS_KEY", key)
    with client(tmp_path) as api:
        path = "/api/page-event"
        for event in ("web_invites", "demo_invited", "demo_step_1", "demo_step_2"):
            assert api.post(path, json={"event": event}).status_code == 204
        for event in (
            "tg_invite",
            "demo_invited",
            "demo_step_1",
            "demo_step_2",
            "demo_step_3",
            "demo_step_4",
            "demo_step_5",
            "demo_finished",
            "demo_replays",
            "demo_step_1",
            "board_opens",
        ):
            assert (
                api.post(path, headers=TELEGRAM, json={"event": event}).status_code
                == 204
            )
        for event in (
            "members",
            "likes",
            "dislikes",
            "tg_bot_cards",
            "tg_demo_first",
            "demo_step_6",
            "demo_step_0",
            "web_invites",
        ):
            assert (
                api.post(path, headers=TELEGRAM, json={"event": event}).status_code
                == 422
            )
        assert (
            api.post(path, json={"event": "demo_step_1", "vote": "like"}).status_code
            == 422
        )
        assert not api.cookies
        counts = (
            api.post("/api/stats", json={"key": key})
            .raise_for_status()
            .json()["totals"]
        )
        assert {k: v for k, v in counts.items() if v} == {
            "web_invites": 1,
            "board_opens": 1,
            "tg_opens": 1,
            "tg_invites": 1,
            "demo_started": 3,
            "demo_invited": 2,
            "demo_replays": 1,
            "demo_step_1": 3,
            "demo_step_2": 2,
            "demo_step_3": 1,
            "demo_step_4": 1,
            "demo_step_5": 1,
            "demo_finished": 1,
            "tg_demo_started": 2,
            "tg_demo_first": 2,
            "tg_demo_finished": 1,
        }
