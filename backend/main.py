"""Same-origin API, team notifications and optional static web client."""

import asyncio
import math
import os
import re
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from secrets import compare_digest, token_urlsafe
from time import time
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, Header, Request, Response, WebSocket
from fastapi import Path as PathParam
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.concurrency import run_in_threadpool
from starlette.requests import HTTPConnection
from starlette.websockets import WebSocketDisconnect

from . import bot, notifications, storage, telegram, web_login
from .config import Limits
from .domain import CardText, Category, Choice, State

DATABASE = Path(__file__).resolve().parents[1] / "data" / "retro.db"
COOKIE = "retro_session"
DEVICE = "retro_device"
WEB_BROWSER = "__Host-retro_web_login"
DEVICE_TTL = 365 * 24 * 60 * 60
LOCAL_HOSTS = {
    f"{host}:{port}" for host in ("127.0.0.1", "localhost") for port in (5173, 8000)
}


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Profile(Command):
    name: str = Field(min_length=1, max_length=32, pattern=r"^[^\p{Cc}]+$")
    initData: SecretStr | None = Field(default=None, max_length=8192)
    webTicket: SecretStr | None = Field(default=None, max_length=128)


class CreateTeam(Profile):
    teamName: str = Field(min_length=1, max_length=64, pattern=r"^[^\p{Cc}]+$")


class Invitation(Command):
    code: str = Field(min_length=1, max_length=64)


class JoinTeam(Profile, Invitation):
    pass


class NewCard(Command):
    text: CardText
    category: Category = "problem"
    problemId: int | None = Field(default=None, strict=True, ge=1, lt=2**63)


class EditCard(Command):
    text: CardText
    originalText: CardText


class Vote(Command):
    vote: Choice


class NextRound(Command):
    round: int = Field(strict=True, ge=1, lt=2**63 - 1)


class PageEvent(Command):
    event: str = Field(min_length=1, max_length=32)


class ReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: SecretStr = Field(max_length=128)


class Launch(Command):
    initData: SecretStr = Field(max_length=8192)


class Restore(Launch):
    teamId: int = Field(strict=True, ge=1, lt=2**63)


class WebVerify(Command):
    idToken: SecretStr = Field(max_length=8192)


class WidgetVerify(BaseModel):
    # Whitespace is part of the signed fields. Do not apply Command's trimming.
    model_config = ConfigDict(extra="forbid", strict=True)
    nonce: SecretStr = Field(max_length=128)
    widget: dict[str, Annotated[str, Field(max_length=2048)] | int] = Field(
        max_length=7, repr=False
    )


class WebRestore(Command):
    ticket: SecretStr = Field(max_length=128)
    teamId: int = Field(strict=True, ge=1, lt=2**63)


class Redeem(Launch):
    code: SecretStr = Field(max_length=64)


class Subscription(Command):
    enabled: bool = Field(strict=True)
    initData: SecretStr | None = Field(default=None, max_length=8192)


def _origin(name: str) -> str:
    value = os.getenv(name, "").strip()
    if (
        not value
        and name == "RETRO_PUBLIC_URL"
        and (domain := os.getenv("RAILWAY_PUBLIC_DOMAIN", "").strip())
    ):
        value = f"https://{domain}"
    if not value:
        return ""
    value = value.removesuffix("/").lower()
    parsed = urlsplit(value)
    if (
        not re.fullmatch(r"https?://[a-z0-9.-]+(:[0-9]{1,5})?", value)
        or not parsed.hostname
        or (
            parsed.scheme != "https"
            and parsed.hostname not in ("127.0.0.1", "localhost")
        )
        or parsed.port == 0
    ):
        raise ValueError(f"{name} must be a single HTTPS origin or local HTTP origin")
    if (parsed.scheme, parsed.port) in {("https", 443), ("http", 80)}:
        return f"{parsed.scheme}://{parsed.hostname}"
    return value


def _request_origin(request: HTTPConnection, origins: dict[str, str]) -> str | None:
    """Match the exact origin of this host. Local development uses an empty origin."""
    host = request.headers.get("host", "").lower()
    source = request.headers.get("origin")
    origin = origins.get(host, "")
    if origins:
        if not origin:
            return None
    elif (
        host not in LOCAL_HOSTS
        or not request.client
        or request.client.host not in ("127.0.0.1", "::1")
    ):
        return None
    if source is None:
        return origin if request.scope.get("method") == "GET" else None
    if origin:
        return origin if source == origin else None
    return "" if source in {f"http://{h}" for h in LOCAL_HOSTS} else None


def _telegram_source(request: Request) -> bool:
    # Self-reported analytics only. No account or session is inferred from this.
    return request.headers.get("x-retro-client") == "telegram"


def _telegram_web(request: HTTPConnection) -> bool:
    # A browser WebSocket cannot send a custom header. Both markers only select
    # a cookie namespace. Host, Origin and the actual session are still checked.
    if not request.app.state.secure:
        return False
    if request.scope["type"] == "websocket":
        return request.query_params.get("embed") == "telegram"
    return request.headers.get("x-retro-embed") == "telegram"


def _cookie_name(request: HTTPConnection, key: str) -> str:
    return (
        request.app.state.cookie_prefix
        + ("tg_" if _telegram_web(request) else "")
        + key
    )


def _session(request: HTTPConnection) -> str:
    return request.cookies.get(_cookie_name(request, COOKIE), "")


Token = Annotated[str, Depends(_session)]
ResourceId = Annotated[int, PathParam(ge=1, le=2**63 - 1)]
ExpectedRound = Annotated[int | None, Header(alias="X-Round", ge=1, le=2**63 - 1)]


def _error(status: int, message: str) -> JSONResponse:
    return JSONResponse({"detail": message}, status_code=status)


def _member_key(request: Request) -> str:
    viewer = request.state.viewer
    if viewer is None:
        return f"guest:{get_remote_address(request)}"
    return f"member:{viewer.id}"


ERRORS = {
    web_login.InvalidLogin: (
        401,
        "Не удалось подтвердить вход. Войдите через Telegram ещё раз.",
    ),
    web_login.LoginUnavailable: (
        503,
        "Сейчас нет связи с Telegram. Попробуйте войти позже.",
    ),
    telegram.InvalidLaunch: (
        401,
        "Не удалось подтвердить профиль. Откройте приложение заново в Telegram.",
    ),
    telegram.WrongProfile: (403, "Этот профиль Telegram не привязан к этой доске."),
    telegram.LinkConflict: (
        409,
        "Профиль уже привязан. Проверьте раздел «Мои команды» в Telegram.",
    ),
    telegram.InvalidCode: (
        409,
        "Код привязки неверен или истёк. Получите новый код в браузере.",
    ),
    storage.NotLoggedIn: (401, "Сессия истекла. Войдите в команду ещё раз."),
    storage.OwnCard: (403, "Свою карточку оценивать нельзя."),
    storage.NotAuthor: (403, "Редактировать карточку может только её автор."),
    storage.CardChanged: (
        409,
        "Текст уже изменился. Откройте карточку заново, чтобы увидеть правки.",
    ),
    storage.Forbidden: (403, "Это действие доступно только создателю команды."),
    storage.UnknownCard: (404, "Карточка не найдена."),
    storage.RoundChanged: (409, "Уже начался другой раунд. Проверьте доску."),
    storage.UnknownTeam: (
        404,
        "Команда не найдена. Проверьте код или попросите новую ссылку.",
    ),
    storage.UnknownMember: (404, "Участник не найден."),
    storage.NameTaken: (
        409,
        "Это имя уже занято. Выберите другое или войдите из прежнего браузера.",
    ),
    storage.InvalidAction: (
        409,
        "Действие недоступно. Проверьте состав команды и карточки.",
    ),
    RequestValidationError: (422, "Проверьте введённые данные."),
}


def create_app(db_path: str | Path | None = None) -> FastAPI:
    limits = Limits.from_env()
    stats_key = os.getenv("RETRO_STATS_KEY", "")
    if stats_key and not re.fullmatch(r"[!-~]{24,128}", stats_key):
        raise ValueError(
            "RETRO_STATS_KEY must contain 24–128 printable ASCII characters without spaces"
        )
    bot_token = os.getenv("RETRO_TELEGRAM_BOT_TOKEN", "")
    bot_username = os.getenv("RETRO_TELEGRAM_BOT_USERNAME", "retro_bordr_bot")
    polling = os.getenv("RETRO_TELEGRAM_POLLING", "1")
    if bot_token:
        if not re.fullmatch(r"[0-9]{1,20}:[A-Za-z0-9_-]{30,128}", bot_token):
            raise ValueError("Invalid RETRO_TELEGRAM_BOT_TOKEN format")
        if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{1,28}[Bb][Oo][Tt]", bot_username):
            raise ValueError("Invalid RETRO_TELEGRAM_BOT_USERNAME format")
        if polling not in ("0", "1"):
            raise ValueError("RETRO_TELEGRAM_POLLING must be 0 or 1")
    public = _origin("RETRO_PUBLIC_URL")
    secure = public.startswith("https://")
    web = (
        web_login.WebLogin(bot_token.partition(":")[0])
        if bot_token and secure
        else None
    )
    store = storage.SQLiteBoard(
        db_path or os.getenv("RETRO_DB_PATH") or DATABASE,
        limits,
        telegram_bot=bot_username if bot_token else None,
        web_login=web is not None,
    )
    profiles = telegram.Profiles(store)
    # All vote URLs share a counter, regardless of the card ID.
    limiter = Limiter(
        key_func=get_remote_address, key_style="endpoint", storage_uri="memory://"
    )
    legacy = _origin("RETRO_LEGACY_URL")
    if legacy and not (secure and legacy.startswith("https://")):
        raise ValueError("RETRO_LEGACY_URL requires two HTTPS origins")
    origins = {urlsplit(url).netloc: url for url in (public, legacy) if url}
    sockets: dict[WebSocket, int] = {}

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        store.initialize()
        workers = []
        if bot_token:
            workers.append(
                asyncio.create_task(notifications.run(store, bot_token, bot_username))
            )
            if polling == "1":
                workers.append(
                    asyncio.create_task(
                        bot.run(bot_token, bot_username, store, on_change)
                    )
                )
        try:
            yield
        finally:
            for worker in workers:
                worker.cancel()
            await asyncio.gather(*workers, return_exceptions=True)
            store.engine.dispose()

    app = FastAPI(title="retro-boardr", lifespan=lifespan, openapi_url=None)
    app.state.limiter = limiter
    app.state.secure = secure
    # Browser cookies are shared across ports. Keep the local demo, dev database
    # and local Compose service from overwriting each other's session.
    prefix = ""
    if public and not secure:
        prefix = f"port{urlsplit(public).port or 80}_"
    elif store.engine.url.database == ":memory:":
        prefix = "demo_"
    app.state.cookie_prefix = prefix

    async def notify(socket: WebSocket, team_id: int):
        try:
            current = await run_in_threadpool(store.session_viewer, _session(socket))
            if not current or current.team_id != team_id:
                sockets.pop(socket, None)
                await asyncio.wait_for(socket.close(code=1008), timeout=1)
                return
            await asyncio.wait_for(socket.send_text("changed"), timeout=1)
        except (RuntimeError, WebSocketDisconnect, OSError, TimeoutError):
            sockets.pop(socket, None)

    async def on_change(team_id: int):
        await asyncio.gather(
            *(
                notify(socket, team)
                for socket, team in tuple(sockets.items())
                if team == team_id
            )
        )

    @app.middleware("http")
    async def same_origin(request: Request, call_next):
        if request.url.path == "/api/health" and request.method == "GET":
            return await call_next(request)
        origin = _request_origin(request, origins)
        if origin is None:
            return _error(403, "Недопустимый адрес приложения.")
        if request.url.path.startswith("/api/telegram/") and not bot_token:
            return _error(404, "Подключение Telegram пока недоступно.")
        if request.url.path.startswith("/api/telegram/web/"):
            if not web or origin != public:
                return _error(404, "Вход через Telegram недоступен на этом адресе.")
            if _telegram_web(request):
                return _error(403, "Откройте сайт в браузере.")
        mutation = request.method not in {"GET", "HEAD"}
        teams = set()
        if mutation and (
            request.headers.get("content-type", "").split(";")[0].strip().lower()
            != "application/json"
        ):
            return _error(415, "Ожидается JSON.")
        # These endpoints never read the session or notify board sockets.
        board_write = mutation and request.url.path.rstrip("/") not in {
            "/api/stats",
            "/api/page-event",
            "/api/invitation",
            "/api/telegram/profiles",
            "/api/telegram/web/begin",
            "/api/telegram/web/verify",
        }
        if board_write:
            current = await run_in_threadpool(store.session_viewer, _session(request))
            request.state.viewer = current
            # A different tab may have switched the shared session since rendering.
            if current is not None:
                if request.headers.get("x-team-id", str(current.team_id)) != str(
                    current.team_id
                ):
                    return _error(
                        409, "Команда сменилась в другой вкладке. Обновите страницу."
                    )
                if request.headers.get("x-user-id", str(current.id)) != str(current.id):
                    return _error(
                        409, "Профиль сменился в другой вкладке. Обновите страницу."
                    )
                teams.add(current.team_id)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        embeddable = secure and request.method == "GET" and request.url.path == "/"
        if not embeddable:
            response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        if origin:
            ws_origin = origin.replace("http", "ws", 1)
            ancestors = "https://web.telegram.org" if embeddable else "'none'"
            pictures = (
                "img-src 'self' https://t.me https://*.telesco.pe; "
                if bot_token
                else ""
            )
            response.headers["Content-Security-Policy"] = (
                f"default-src 'self'; base-uri 'none'; frame-ancestors {ancestors}; "
                f"{pictures}"
                "object-src 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; "
                f"connect-src 'self' {ws_origin}"
            )
        if (
            board_write
            and response.status_code == 200
            and not request.url.path.endswith("/match/claim")
            and request.url.path not in {"/api/telegram/code", "/api/telegram/remind"}
        ):
            joined_team = getattr(request.state, "joined_team", None)
            if joined_team is not None:
                teams.add(joined_team)
            await asyncio.gather(*(on_change(team_id) for team_id in teams))
        return response

    async def api_error(_, exc):
        return _error(*ERRORS[type(exc)])

    for error in ERRORS:
        app.add_exception_handler(error, api_error)

    @app.exception_handler(storage.CapacityReached)
    async def capacity_error(_, exc: storage.CapacityReached):
        return _error(409, exc.detail)

    @app.exception_handler(notifications.Cooldown)
    async def reminder_cooldown(_, exc: notifications.Cooldown):
        response = _error(
            429,
            f"Вы уже добавили напоминание в очередь. Повторите через {math.ceil(exc.seconds / 60)} мин.",
        )
        response.headers["Retry-After"] = str(exc.seconds)
        return response

    @app.exception_handler(RateLimitExceeded)
    async def rate_error(request: Request, _: RateLimitExceeded):
        item, keys = request.state.view_rate_limit
        reset, _remaining = limiter.limiter.get_window_stats(item, *keys)
        wait = max(1, math.ceil(reset - time()))
        delay = f"{wait} сек." if wait < 60 else f"{math.ceil(wait / 60)} мин."
        response = _error(429, f"Слишком много запросов. Попробуйте через {delay}")
        response.headers["Retry-After"] = str(wait)
        return response

    def set_cookie(
        request: Request, response: Response, key: str, value: str, ttl: int
    ):
        embedded = _telegram_web(request)
        response.set_cookie(
            _cookie_name(request, key),
            value,
            path="/api",
            max_age=ttl,
            expires=0 if ttl == 0 else None,
            httponly=True,
            secure=secure,
            samesite="none" if embedded else "lax",
        )
        if embedded:
            # Starlette's partitioned=True requires Python 3.14. Extend only
            # the Set-Cookie header just serialized, including on logout.
            name, cookie = response.raw_headers[-1]
            response.raw_headers[-1] = (name, cookie + b"; Partitioned")

    def device(request: Request, response: Response) -> str:
        value = request.cookies.get(_cookie_name(request, DEVICE))
        if not value or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", value):
            value = token_urlsafe(32)
        set_cookie(request, response, DEVICE, value, DEVICE_TTL)
        return value

    def clear_web_login(request: Request, response: Response):
        if web and not _telegram_web(request) and WEB_BROWSER in request.cookies:
            web.discard(request.cookies[WEB_BROWSER])
            response.delete_cookie(
                WEB_BROWSER, secure=True, httponly=True, samesite="strict"
            )

    def enter(request: Request, response: Response, result: tuple[State, str]) -> State:
        state, new_token = result
        clear_web_login(request, response)
        request.state.joined_team = state.team.id
        set_cookie(request, response, COOKIE, new_token, storage.SESSION_TTL)
        return state

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.post("/api/page-event", status_code=204)
    @limiter.limit(f"{limits.events_per_minute}/minute")
    def page_event(request: Request, payload: PageEvent):
        try:
            store.record_event(payload.event, telegram=_telegram_source(request))
        except ValueError:
            return _error(422, "Неизвестное событие.")
        return Response(status_code=204)

    @app.post("/api/stats")
    @limiter.limit(f"{limits.stats_per_minute}/minute")
    def stats(request: Request, payload: ReportRequest):
        if not stats_key:
            return _error(404, "Владелец сервиса ещё не настроил доступ к статистике.")
        if not compare_digest(
            payload.key.get_secret_value().encode(), stats_key.encode()
        ):
            return _error(401, "Неверный ключ доступа.")
        return store.statistics()

    @app.get("/api/state")
    def state(request: Request, response: Response, token: Token) -> State:
        return store.state(token, device(request, response) if token else "")

    tg_rate = f"{limits.telegram_per_minute}/minute"

    def set_browser(response: Response, browser: str):
        response.set_cookie(
            WEB_BROWSER,
            browser,
            max_age=web_login.TTL,
            secure=True,
            httponly=True,
            samesite="strict",
        )

    @app.post("/api/telegram/web/begin")
    @limiter.limit(tg_rate)
    def begin_web_login(request: Request, response: Response, payload: Command):
        web.discard(request.cookies.get(WEB_BROWSER, ""))
        browser = token_urlsafe(32)
        set_browser(response, browser)
        return {"clientId": web.client_id, "nonce": web.begin(browser)}

    @app.post("/api/telegram/web/verify")
    @limiter.limit(tg_rate)
    def verify_web_login(
        request: Request, response: Response, payload: WebVerify | WidgetVerify
    ):
        browser = request.cookies.get(WEB_BROWSER, "")
        if isinstance(payload, WidgetVerify):
            uid, name, ticket = web.verify_widget(
                browser,
                payload.nonce.get_secret_value(),
                payload.widget,
                bot_token,
                store.consume_widget_login,
            )
        else:
            uid, name, ticket = web.verify(browser, payload.idToken.get_secret_value())
        set_browser(response, browser)
        return {
            **profiles.list_for(telegram.Identity(uid, None)),
            "name": name,
            "ticket": ticket,
            "expiresIn": web_login.TTL,
        }

    @app.post("/api/telegram/web/restore")
    @limiter.limit(tg_rate)
    def restore_web_login(
        request: Request, response: Response, token: Token, payload: WebRestore
    ) -> State:
        with web.claim(
            request.cookies.get(WEB_BROWSER, ""), payload.ticket.get_secret_value()
        ) as uid:
            result = profiles.restore(
                token, telegram.Identity(uid, None), payload.teamId
            )
        return enter(request, response, result)

    @app.post("/api/telegram/profiles")
    @limiter.limit(tg_rate)
    def telegram_profiles(request: Request, payload: Launch):
        identity = telegram.verify(payload.initData.get_secret_value(), bot_token)
        return profiles.list_for(identity)

    @app.post("/api/telegram/restore")
    @limiter.limit(tg_rate)
    def restore(
        request: Request, response: Response, token: Token, payload: Restore
    ) -> State:
        identity = telegram.verify(payload.initData.get_secret_value(), bot_token)
        return enter(
            request, response, profiles.restore(token, identity, payload.teamId)
        )

    @app.post("/api/telegram/code")
    @limiter.limit(tg_rate, key_func=_member_key)
    def link_code(request: Request, token: Token, payload: Command):
        return profiles.code(token)

    @app.post("/api/telegram/redeem")
    @limiter.limit(tg_rate)
    def redeem(
        request: Request, response: Response, token: Token, payload: Redeem
    ) -> State:
        identity = telegram.verify(payload.initData.get_secret_value(), bot_token)
        return enter(
            request,
            response,
            profiles.redeem(token, identity, payload.code.get_secret_value()),
        )

    @app.post("/api/telegram/link")
    @limiter.limit(tg_rate, key_func=_member_key)
    def link(request: Request, token: Token, payload: Launch) -> State:
        return profiles.link(
            token, telegram.verify(payload.initData.get_secret_value(), bot_token)
        )

    @app.post("/api/telegram/unlink")
    @limiter.limit(tg_rate, key_func=_member_key)
    def unlink(request: Request, token: Token, payload: Command) -> State:
        return profiles.unlink(token)

    @app.post("/api/telegram/notifications")
    @limiter.limit(tg_rate, key_func=_member_key)
    def subscription(request: Request, token: Token, payload: Subscription) -> State:
        identity = None
        if payload.enabled and payload.initData:
            identity = telegram.verify(payload.initData.get_secret_value(), bot_token)
        return profiles.subscribe(token, identity, payload.enabled)

    @app.post("/api/telegram/remind")
    @limiter.limit(tg_rate, key_func=_member_key)
    def remind(request: Request, token: Token, payload: NextRound):
        return {"queued": profiles.remind(token, payload.round)}

    @contextmanager
    def verified_id(request: Request, payload: Profile):
        # A failed login must never silently become a nickname-only signup.
        fields = payload.model_fields_set
        if "webTicket" in fields:
            if (
                "initData" in fields
                or payload.webTicket is None
                or not web
                or request.headers.get("origin") != public
                or _telegram_web(request)
            ):
                raise web_login.InvalidLogin
            with web.claim(
                request.cookies.get(WEB_BROWSER, ""),
                payload.webTicket.get_secret_value(),
            ) as uid:
                yield uid
        elif "initData" in fields:
            if payload.initData is None:
                raise telegram.InvalidLaunch
            yield telegram.verify(payload.initData.get_secret_value(), bot_token).id
        else:
            yield None

    @app.post("/api/invitation")
    @limiter.limit(f"{limits.joins_per_minute}/minute")
    def invitation(request: Request, payload: Invitation) -> dict[str, str]:
        return {"teamName": store.invitation_name(payload.code)}

    @app.post("/api/teams")
    @limiter.limit(f"{limits.teams_per_hour}/hour")
    def create_team(
        payload: CreateTeam, request: Request, response: Response, token: Token
    ) -> State:
        with verified_id(request, payload) as telegram_id:
            result = store.create_team(
                token,
                device(request, response),
                payload.teamName,
                payload.name,
                telegram=bool(payload.initData) or _telegram_source(request),
                telegram_id=telegram_id,
            )
        return enter(request, response, result)

    @app.post("/api/join")
    @limiter.limit(f"{limits.joins_per_minute}/minute")
    def join(
        payload: JoinTeam, request: Request, response: Response, token: Token
    ) -> State:
        with verified_id(request, payload) as telegram_id:
            result = store.join_team(
                token,
                device(request, response),
                payload.code,
                payload.name,
                telegram=bool(payload.initData) or _telegram_source(request),
                telegram_id=telegram_id,
            )
        return enter(request, response, result)

    @app.post("/api/logout")
    def logout(
        payload: Command, request: Request, response: Response, token: Token
    ) -> State:
        state = store.logout(token)
        clear_web_login(request, response)
        set_cookie(request, response, COOKIE, "", 0)
        return state

    @app.post("/api/cards")
    @limiter.limit(f"{limits.cards_per_minute}/minute", key_func=_member_key)
    def create_card(
        request: Request, payload: NewCard, token: Token, expected: ExpectedRound = None
    ) -> State:
        return store.add_card(
            token,
            payload.text,
            expected,
            category=payload.category,
            problem_id=payload.problemId,
        )

    @app.patch("/api/cards/{id}")
    @limiter.limit(f"{limits.cards_per_minute}/minute", key_func=_member_key)
    def edit_card(
        request: Request,
        id: ResourceId,
        payload: EditCard,
        token: Token,
        expected: ExpectedRound = None,
    ) -> State:
        return store.edit_card(token, id, payload.text, payload.originalText, expected)

    @app.put("/api/cards/{id}/vote")
    @limiter.limit(f"{limits.votes_per_minute}/minute", key_func=_member_key)
    def vote(request: Request, id: ResourceId, payload: Vote, token: Token) -> State:
        return store.vote(token, id, payload.vote)

    @app.post("/api/cards/{id}/match/claim")
    def claim_match(id: ResourceId, payload: Command, token: Token) -> dict[str, bool]:
        return {"claimed": store.claim_match(token, id)}

    @app.post("/api/members/{id}/remove")
    def remove_member(id: ResourceId, payload: Command, token: Token) -> State:
        return store.remove_member(token, id)

    @app.post("/api/discussion")
    def start_discussion(
        payload: Command, token: Token, expected: ExpectedRound = None
    ) -> State:
        return store.start_discussion(token, expected)

    @app.post("/api/rounds")
    @limiter.limit(f"{limits.rounds_per_hour}/hour", key_func=_member_key)
    def next_round(request: Request, payload: NextRound, token: Token) -> State:
        return store.next_round(token, payload.round)

    @app.websocket("/api/events")
    async def events(socket: WebSocket, token: Token):
        if _request_origin(socket, origins) is None:
            await socket.close(code=1008)
            return
        viewer = await run_in_threadpool(store.session_viewer, token)
        if viewer is None:
            await socket.close(code=1008)
            return
        await socket.accept()
        sockets[socket] = viewer.team_id
        try:
            while (await socket.receive())["type"] != "websocket.disconnect":
                pass
        except WebSocketDisconnect:
            pass
        finally:
            sockets.pop(socket, None)

    static_dir = os.getenv("RETRO_STATIC_DIR")
    if static_dir:

        @app.get("/stats")
        def stats_page():
            return FileResponse(
                Path(static_dir) / "index.html", headers={"X-Robots-Tag": "noindex"}
            )

        app.mount("/", StaticFiles(directory=static_dir, html=True), name="frontend")
    return app


app = create_app()
