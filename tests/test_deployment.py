import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.main import create_app

ORIGIN = "https://board.example.org"
LEGACY = "https://old.example.org"
EVENTS = "wss://board.example.org/api/events"
TEAM = {"teamName": "Север", "name": "Искра"}
EMBED = {"X-Retro-Embed": "telegram"}
EMBED_EVENTS = EVENTS + "?embed=telegram"
TELEGRAM_WEB = "https://web.telegram.org"


@pytest.fixture
def public_db(monkeypatch, tmp_path):
    static = tmp_path / "dist"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<title>Retro</title>", encoding="utf-8")
    (static / "assets/app.js").write_text("export {};", encoding="utf-8")
    monkeypatch.setenv("RETRO_STATIC_DIR", str(static))
    monkeypatch.setenv("RETRO_PUBLIC_URL", ORIGIN)
    return tmp_path / "test.db"


@pytest.fixture
def public_app(public_db):
    return create_app(public_db)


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


@pytest.mark.parametrize(
    ("primary", "legacy"),
    [
        ("", LEGACY),
        ("http://127.0.0.1:8080", LEGACY),
        (ORIGIN, "http://localhost:8080"),
        (ORIGIN, "http://old.example.org"),
        (ORIGIN, f"{LEGACY}/path"),
        (ORIGIN, f"{LEGACY}?q=x"),
        (ORIGIN, "https://*.example.org"),
        (ORIGIN, f"{LEGACY},https://third.example.org"),
    ],
)
def test_legacy_url_requires_two_valid_https_origins(
    monkeypatch, tmp_path, primary, legacy
):
    monkeypatch.delenv("RAILWAY_PUBLIC_DOMAIN", raising=False)
    monkeypatch.setenv("RETRO_PUBLIC_URL", primary)
    monkeypatch.setenv("RETRO_LEGACY_URL", legacy)
    with pytest.raises(ValueError):
        create_app(tmp_path / "test.db")


def test_empty_legacy_url_keeps_only_the_primary_domain(monkeypatch, public_db):
    monkeypatch.setenv("RETRO_LEGACY_URL", "")
    with TestClient(create_app(public_db), base_url=ORIGIN) as client:
        assert client.get("/").is_success
        assert client.get(f"{LEGACY}/api/state").status_code == 403


@pytest.mark.parametrize("site,other", [(ORIGIN, LEGACY), (LEGACY, ORIGIN)])
def test_both_domains_isolate_sessions_origins_and_websockets(
    monkeypatch, public_db, site, other
):
    monkeypatch.setenv("RETRO_LEGACY_URL", f"{LEGACY}:443/")
    same = {"Origin": site}
    ws = site.replace("https://", "wss://")
    with TestClient(create_app(public_db), base_url=site) as client:
        page = client.get("/").raise_for_status()
        policy = page.headers["content-security-policy"]
        connect = [
            item.strip()
            for item in policy.split(";")
            if item.strip().startswith("connect-src ")
        ]
        assert connect == [f"connect-src 'self' {ws}"]
        result = client.post("/api/teams", headers=same, json=TEAM).raise_for_status()
        assert set(result.cookies) == {"retro_session", "retro_device"}
        assert all(c.secure and not c.domain_specified for c in result.cookies.jar)
        assert client.get("/api/state").json()["me"] == result.json()["me"]
        guest = client.get(f"{other}/api/state").raise_for_status().json()
        assert guest["me"] is None
        mismatched = client.get("/api/state", headers={"Origin": other})
        assert mismatched.status_code == 403
        assert client.get("https://third.example.org/api/state").status_code == 403

        for headers in (
            {"Origin": other},
            {},
            {"Origin": "https://third.example.org"},
            {"Host": "third.example.org", **same},
        ):
            assert (
                client.post("/api/logout", headers=headers, json={}).status_code == 403
            )
            with (
                pytest.raises(WebSocketDisconnect) as error,
                client.websocket_connect(f"{ws}/api/events", headers=headers),
            ):
                pytest.fail("Accepted websocket without a matching origin")
            assert error.value.code == 1008

        # A separate session on the other domain still sees the same board.
        invite = {"code": result.json()["team"]["code"], "name": "Облако"}
        with client.websocket_connect(f"{ws}/api/events", headers=same) as socket:
            joined = client.post(
                f"{other}/api/join", headers={"Origin": other}, json=invite
            ).raise_for_status()
            assert socket.receive_text() == "changed"
        assert client.get("/api/state").json()["me"] == result.json()["me"]
        assert client.get(f"{other}/api/state").json()["me"] == joined.json()["me"]
        assert joined.json()["me"] != result.json()["me"]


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


def test_only_the_https_landing_page_allows_telegram_web_frames(public_app):
    with TestClient(public_app, base_url=ORIGIN) as client:
        page = client.get("/")
        assert "x-frame-options" not in page.headers
        assert (
            f"frame-ancestors {TELEGRAM_WEB};"
            in page.headers["content-security-policy"]
        )
        for path in ("/stats", "/index.html", "/assets/app.js", "/api/state"):
            result = client.get(path, headers=EMBED)
            assert result.headers["x-frame-options"] == "DENY"
            assert (
                "frame-ancestors 'none';" in result.headers["content-security-policy"]
            )


def test_local_http_does_not_enable_cross_site_cookies(monkeypatch, tmp_path):
    origin = "http://127.0.0.1:8080"
    monkeypatch.setenv("RETRO_PUBLIC_URL", origin)
    with TestClient(create_app(tmp_path / "test.db"), base_url=origin) as client:
        assert client.get("/").headers["x-frame-options"] == "DENY"
        result = client.post(
            "/api/teams", headers={"Origin": origin, **EMBED}, json=TEAM
        )
        assert result.is_success
        for cookie in result.headers.get_list("set-cookie"):
            assert "SameSite=lax" in cookie and "Partitioned" not in cookie
        assert client.get("/api/state").json()["me"] == result.json()["me"]


def test_embedded_session_device_and_logout_are_independent(public_app):
    with TestClient(public_app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        owner = client.post("/api/teams", json=TEAM).raise_for_status()
        for cookie in owner.headers.get_list("set-cookie"):
            assert "SameSite=lax" in cookie and "Partitioned" not in cookie
        assert client.get("/api/state", headers=EMBED).json()["me"] is None
        assert (
            client.get("/api/state?embed=telegram").json()["me"] == owner.json()["me"]
        )
        invitation = {"code": owner.json()["team"]["code"], "name": TEAM["name"]}
        # A browser holding both cookie types cannot reuse the owner's device.
        assert (
            client.post("/api/join", headers=EMBED, json=invitation).status_code == 409
        )
        invitation["name"] = "Гость"
        joined = client.post(
            "/api/join", headers=EMBED, json=invitation
        ).raise_for_status()
        assert set(joined.cookies) == {"tg_retro_session", "tg_retro_device"}
        for cookie in joined.headers.get_list("set-cookie"):
            for attribute in (
                "Secure",
                "HttpOnly",
                "SameSite=none",
                "Partitioned",
                "Path=/api",
            ):
                assert attribute in cookie
        guest = joined.json()["me"]
        assert guest != owner.json()["me"]
        assert client.get("/api/state", headers=EMBED).json()["me"] == guest
        assert client.get("/api/state").json()["me"] == owner.json()["me"]
        assert (
            client.post("/api/rounds", headers=EMBED, json={"round": 1}).status_code
            == 403
        )
        logout = client.post("/api/logout", headers=EMBED, json={}).raise_for_status()
        deletion = logout.headers["set-cookie"]
        assert (
            "Max-Age=0" in deletion
            and "Partitioned" in deletion
            and "Secure" in deletion
        )
        assert "tg_retro_session" not in client.cookies
        assert client.get("/api/state", headers=EMBED).json()["me"] is None
        assert client.get("/api/state").json()["me"] == owner.json()["me"]
        returned = client.post(
            "/api/join", headers=EMBED, json=invitation
        ).raise_for_status()
        assert returned.json()["me"] == guest


def test_embedded_websocket_uses_its_own_session_and_same_origin(public_app):
    with TestClient(public_app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        client.post("/api/teams", json=TEAM).raise_for_status()
        with (
            pytest.raises(WebSocketDisconnect) as error,
            client.websocket_connect(EMBED_EVENTS),
        ):
            pytest.fail("Used ordinary session in embedded socket")
        assert error.value.code == 1008
        client.post("/api/teams", headers=EMBED, json=TEAM).raise_for_status()
        wrong_origin = {"Origin": TELEGRAM_WEB}
        assert (
            client.post(
                "/api/logout", headers={**EMBED, **wrong_origin}, json={}
            ).status_code
            == 403
        )
        with (
            pytest.raises(WebSocketDisconnect) as error,
            client.websocket_connect(EMBED_EVENTS, headers=wrong_origin),
        ):
            pytest.fail("Accepted Telegram as the API origin")
        assert error.value.code == 1008
        with client.websocket_connect(EMBED_EVENTS) as socket:
            client.post(
                "/api/cards", headers=EMBED, json={"text": "Ревью"}
            ).raise_for_status()
            assert socket.receive_text() == "changed"
            client.post("/api/logout", headers=EMBED, json={}).raise_for_status()
            with pytest.raises(WebSocketDisconnect) as error:
                socket.receive_text()
            assert error.value.code == 1008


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
