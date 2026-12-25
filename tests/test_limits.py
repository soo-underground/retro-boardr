from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.storage import CapacityReached, SQLiteBoard


def test_default_capacity_accepts_the_hundredth_and_rejects_the_next(monkeypatch):
    for key in ("RETRO_MAX_TEAMS", "RETRO_MAX_MEMBERS", "RETRO_MAX_CARDS"):
        monkeypatch.delenv(key, raising=False)
    board = SQLiteBoard(":memory:")
    board.initialize()
    try:
        initial, owner = board.create_team("", "owner", "Север", "Аня")
        code = initial.team.code
        for i in range(99):
            board.create_team("", "owner", f"Команда {i}", "Аня")
            board.join_team("", f"device{i}", code, f"Участник {i}")
        for i in range(100):
            board.add_card(owner, f"Тема {i}")

        full = board.state(owner)
        assert len(full.members) == len(full.cards) == 100
        with pytest.raises(CapacityReached):
            board.create_team(owner, "owner", "Лишняя команда", "Аня")
        with pytest.raises(CapacityReached):
            board.join_team("", "guest", code, "Новый")
        with pytest.raises(CapacityReached):
            board.add_card(owner, "Лишняя тема")
        assert board.state(owner) == full
    finally:
        board.engine.dispose()


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("RETRO_MAX_TEAMS", "0"),
        ("RETRO_MAX_MEMBERS", "-1"),
        ("RETRO_MAX_CARDS", "1.5"),
        ("RETRO_TEAMS_PER_HOUR", "0"),
        ("RETRO_CARDS_PER_MINUTE", "no"),
    ],
)
def test_invalid_capacity_stops_startup(monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with pytest.raises(ValueError):
        create_app(":memory:")


def client(path):
    return TestClient(
        create_app(path),
        base_url="http://127.0.0.1:8000",
        headers={"Origin": "http://127.0.0.1:5173"},
        client=("127.0.0.1", 50000),
    )


def post(browser, endpoint, **payload):
    return browser.post("/api/" + endpoint, json=payload).raise_for_status().json()


def test_capacity_is_per_team_and_only_blocks_new_entries(monkeypatch, tmp_path):
    monkeypatch.setenv("RETRO_MAX_TEAMS", "2")
    monkeypatch.setenv("RETRO_MAX_MEMBERS", "2")
    monkeypatch.setenv("RETRO_MAX_CARDS", "1")
    path = tmp_path / "test.db"
    with client(path) as a, client(path) as b, client(path) as member:
        north = post(a, "teams", teamName="Север", name="Аня")["team"]
        profile = {"code": north["code"], "name": "Гость"}
        me = post(member, "join", **profile)["me"]
        post(member, "logout")
        extra = {"code": north["code"], "name": "Новый"}
        assert member.post("/api/join", json=extra).status_code == 409
        assert post(member, "join", **profile)["me"] == me
        post(a, "cards", text="Первая")
        assert member.post("/api/cards", json={"text": "Вторая"}).status_code == 409

        south = post(b, "teams", teamName="Юг", name="Аня")["team"]
        post(b, "cards", text="Своя тема")
        removed = post(a, f"members/{me['id']}/remove")
        post(member, "join", code=removed["team"]["code"], name="Новый")
        post(member, "join", code=south["code"], name="Новый")
        post(a, "rounds", round=1)
        post(a, "cards", text="Новая тема")
        assert b.get("/api/state").json()["cards"][0]["text"] == "Своя тема"


def test_lowering_capacity_preserves_existing_data(monkeypatch, tmp_path):
    path = tmp_path / "test.db"
    monkeypatch.setenv("RETRO_MAX_CARDS", "2")
    with client(path) as owner:
        post(owner, "teams", teamName="Север", name="Аня")
        post(owner, "cards", text="Первая")
        full = post(owner, "cards", text="Вторая")
    monkeypatch.setenv("RETRO_MAX_CARDS", "1")
    with client(path) as returning:
        returning.cookies.update(owner.cookies)
        assert returning.post("/api/cards", json={"text": "Третья"}).status_code == 409
        assert returning.get("/api/state").json() == full


def test_two_connections_compete_for_the_last_team(monkeypatch, tmp_path):
    monkeypatch.setenv("RETRO_MAX_TEAMS", "1")
    path = tmp_path / "test.db"
    barrier = Barrier(2, timeout=5)

    def create(browser):
        barrier.wait()
        return browser.post("/api/teams", json={"teamName": "Север", "name": "Аня"})

    with (
        client(path) as a,
        client(path) as b,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        responses = sorted(pool.map(create, (a, b)), key=lambda r: r.status_code)
        assert [r.status_code for r in responses] == [200, 409]
        assert responses[1].json()["detail"]
