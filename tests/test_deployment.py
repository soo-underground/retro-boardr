import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.main import create_app

ORIGIN = "https://board.example.org"
EVENTS = "wss://board.example.org/api/events"
TEAM = {"teamName": "Север", "name": "Искра"}


@pytest.fixture
def public_app(monkeypatch, tmp_path):
    static = tmp_path / "dist"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<title>Retro</title>", encoding="utf-8")
    (static / "assets/app.js").write_text("export {};", encoding="utf-8")
    monkeypatch.setenv("RETRO_STATIC_DIR", str(static))
    monkeypatch.setenv("RETRO_PUBLIC_URL", ORIGIN)
    return create_app(tmp_path / "test.db")


@pytest.mark.parametrize(
    "url",
    [
        "http://board.example.org",
        f"{ORIGIN}/path",
        f"{ORIGIN}?q=x",
        "https://*.example.org",
    ],
)
def test_public_url_requires_a_single_https_origin(monkeypatch, tmp_path, url):
    monkeypatch.setenv("RETRO_PUBLIC_URL", url)
    with pytest.raises(ValueError):
        create_app(tmp_path / "test.db")


def test_railway_domain_enables_https_and_websocket(monkeypatch, tmp_path):
    monkeypatch.delenv("RETRO_PUBLIC_URL", raising=False)
    monkeypatch.setenv("RAILWAY_PUBLIC_DOMAIN", "board.example.org")
    app = create_app(tmp_path / "test.db")
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        assert client.get(
            "/api/health", headers={"Host": "healthcheck.railway.app"}
        ).is_success
        assert client.post("/api/teams", json=TEAM).is_success
        assert all(cookie.secure for cookie in client.cookies.jar)
        with client.websocket_connect(EVENTS) as socket:
            assert client.post("/api/cards", json={"text": "Ревью"}).is_success
            assert socket.receive_text() == "changed"


def test_railway_domain_validated_unless_overridden(monkeypatch, tmp_path):
    monkeypatch.delenv("RETRO_PUBLIC_URL", raising=False)
    monkeypatch.setenv("RAILWAY_PUBLIC_DOMAIN", "board.example.org/path")
    with pytest.raises(ValueError):
        create_app(tmp_path / "test.db")
    monkeypatch.setenv("RETRO_PUBLIC_URL", ORIGIN)
    with TestClient(create_app(tmp_path / "test.db"), base_url=ORIGIN) as client:
        assert client.get("/api/state").is_success


def test_default_https_port_matches_browser_origin(monkeypatch, tmp_path):
    monkeypatch.setenv("RETRO_PUBLIC_URL", f"{ORIGIN}:443/")
    app = create_app(tmp_path / "test.db")
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        assert client.post("/api/teams", json=TEAM).status_code == 200


def test_static_client_and_api_share_the_https_origin(public_app):
    with TestClient(public_app, base_url=ORIGIN) as client:
        page = client.get("/")
        assert page.status_code == 200 and page.text == "<title>Retro</title>"
        assert "wss://board.example.org" in page.headers["content-security-policy"]
        assert client.get("/assets/app.js").text == "export {};"
        assert client.get("/api/state").json()["me"] is None
        assert client.get("/test.db").status_code == 404

        result = client.post("/api/teams", headers={"Origin": ORIGIN}, json=TEAM)
        assert result.status_code == 200
        cookies = list(client.cookies.jar)
        assert {c.name for c in cookies} == {"retro_session", "retro_device"}
        assert all(c.secure and c.has_nonstandard_attr("HttpOnly") for c in cookies)
        assert client.get("/api/state").json()["me"] == result.json()["me"]


def test_public_host_and_origin_are_checked_independently(public_app):
    with TestClient(public_app, base_url=ORIGIN) as client:
        wrong_host = {"Host": "other.example.org", "Origin": ORIGIN}
        assert client.get("/", headers=wrong_host).status_code == 403
        assert client.get("/api/state", headers=wrong_host).status_code == 403
        for headers in (wrong_host, {}, {"Origin": "https://other.example.org"}):
            assert (
                client.post("/api/teams", json=TEAM, headers=headers).status_code == 403
            )
        assert client.get("/api/state").json()["team"] is None


def test_old_tab_cannot_add_a_card_to_the_new_team(public_app):
    with TestClient(public_app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        old = client.post("/api/teams", json=TEAM).json()["team"]
        client.post("/api/logout", json={}).raise_for_status()
        new = client.post("/api/teams", json={**TEAM, "teamName": "Юг"}).json()["team"]
        card = {"text": "Ревью"}
        stale = client.post(
            "/api/cards", headers={"X-Team-Id": str(old["id"])}, json=card
        )
        assert stale.status_code == 409
        assert client.get("/api/state").json()["cards"] == []
        current = client.post(
            "/api/cards", headers={"X-Team-Id": str(new["id"])}, json=card
        )
        assert current.status_code == 200 and len(current.json()["cards"]) == 1


def test_old_tab_cannot_act_as_another_member_of_the_same_team(public_app):
    with TestClient(public_app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        previous = client.post("/api/teams", json=TEAM).raise_for_status().json()
        team = previous["team"]
        client.post("/api/logout", json={}).raise_for_status()
        invitation = {"code": team["code"], "name": "Облако"}
        current = client.post("/api/join", json=invitation).raise_for_status().json()
        headers = {"X-Team-Id": str(team["id"]), "X-User-Id": str(previous["me"]["id"])}
        card = {"text": "Ревью"}
        assert client.post("/api/cards", headers=headers, json=card).status_code == 409
        assert client.get("/api/state").json()["cards"] == []
        headers["X-User-Id"] = str(current["me"]["id"])
        created = client.post(
            "/api/cards", headers=headers, json=card
        ).raise_for_status()
        assert created.json()["cards"][0]["authorId"] == current["me"]["id"]


def test_websocket_requires_a_session_and_matching_origin(public_app):
    with TestClient(public_app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        with (
            pytest.raises(WebSocketDisconnect) as error,
            client.websocket_connect(EVENTS),
        ):
            pytest.fail("Guest connection accepted")
        assert error.value.code == 1008
        client.post("/api/teams", json=TEAM).raise_for_status()
        with (
            pytest.raises(WebSocketDisconnect) as error,
            client.websocket_connect(
                EVENTS, headers={"Origin": "https://other.example.org"}
            ),
        ):
            pytest.fail("Cross-origin connection accepted")
        assert error.value.code == 1008


def test_websocket_only_notifies_its_team_and_closes_on_logout(public_app):
    # Capture outbound frames at the ASGI boundary. No sleeps or blocking negative reads.
    frames = []

    async def record(scope, receive, send):
        async def capture(message):
            if message["type"] in ("websocket.send", "websocket.close"):
                frames.append(message)
            await send(message)

        await public_app(scope, receive, capture)

    with TestClient(record, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        client.post("/api/teams", json=TEAM).raise_for_status()
        with client.websocket_connect(EVENTS):
            # Keep both browser sessions on the same event loop.
            original = client.cookies.jar
            client.cookies = {}
            client.post(
                "/api/teams", json={**TEAM, "teamName": "Юг"}
            ).raise_for_status()
            client.post("/api/cards", json={"text": "Чужая тема"}).raise_for_status()
            assert frames == []

            client.cookies = original
            client.post("/api/cards", json={"text": "Своя тема"}).raise_for_status()
            assert frames == [{"type": "websocket.send", "text": "changed"}]
            client.post("/api/logout", json={}).raise_for_status()
            assert frames[-1]["type"] == "websocket.close"
            assert frames[-1]["code"] == 1008
