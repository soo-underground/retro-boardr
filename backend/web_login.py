"""Verify Telegram Login and exchange browser-bound challenges for team access."""

import secrets
import threading
import unicodedata
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from json import JSONDecodeError
from time import monotonic, time

import jwt

ISSUER = "https://oauth.telegram.org"
TTL = 300
MAX_PENDING = 2048


class InvalidLogin(Exception):
    pass


class LoginUnavailable(Exception):
    pass


@dataclass
class _Attempt:
    expires: float
    value: str
    telegram_id: int | None
    busy: bool = False


def _name_hint(name: object) -> str:
    if not isinstance(name, str):
        return ""
    return "".join(
        c for c in name if unicodedata.category(c) not in {"Cc", "Cf", "Cs"}
    ).strip()[:32]


class WebLogin:
    """Short-lived login state for a single FastAPI worker. Never store ID tokens."""

    def __init__(self, client_id: str):
        self.client_id = client_id
        self._keys = jwt.PyJWKClient(f"{ISSUER}/.well-known/jwks.json", timeout=4)
        self._lock = threading.Lock()
        self._attempts: OrderedDict[str, _Attempt] = OrderedDict()

    def _issue(self, browser: str, telegram_id: int | None) -> str:
        # All entries share a TTL. Replacing a challenge moves it to the end.
        now = monotonic()
        self._attempts.pop(browser, None)
        while self._attempts and (
            len(self._attempts) >= MAX_PENDING
            or next(iter(self._attempts.values())).expires <= now
        ):
            self._attempts.popitem(last=False)
        value = secrets.token_urlsafe(32)
        self._attempts[browser] = _Attempt(now + TTL, value, telegram_id)
        return value

    def _active(self, browser: str) -> _Attempt:
        attempt = self._attempts.get(browser)
        if not attempt or attempt.expires <= monotonic() or attempt.busy:
            raise InvalidLogin
        return attempt

    def begin(self, browser: str) -> str:
        if not browser:
            raise InvalidLogin
        with self._lock:
            return self._issue(browser, None)

    def discard(self, browser: str) -> None:
        with self._lock:
            self._attempts.pop(browser, None)

    def _identity(self, id_token: str, nonce: str) -> tuple[int, str]:
        try:
            header = jwt.get_unverified_header(id_token)
            if header.get("alg") != "RS256" or not header.get("kid"):
                raise InvalidLogin
            key = self._keys.get_signing_key(header["kid"])
            if key.algorithm_name != "RS256":
                raise InvalidLogin
            claims = jwt.decode(
                id_token,
                key,
                algorithms=["RS256"],
                issuer=ISSUER,
                audience=self.client_id,
                options={
                    "strict_aud": True,
                    "require": ["iss", "aud", "exp", "iat", "sub", "nonce", "id"],
                },
            )
        except (
            jwt.PyJWKClientConnectionError,
            jwt.PyJWKSetError,
            JSONDecodeError,
            OSError,
        ) as exc:
            raise LoginUnavailable from exc
        except (
            jwt.PyJWTError,
            ValueError,
            TypeError,
            RecursionError,
            OverflowError,
        ) as exc:
            raise InvalidLogin from exc
        # Telegram's profile scope includes the Bot API user ID separately
        # from the OIDC subject. Only the former matches existing memberships.
        uid = claims["id"]
        if (
            type(uid) is not int
            or not 0 < uid < 2**52
            or not claims["sub"].strip()
            or type(claims["iat"]) is not int
            or type(claims["exp"]) is not int
            or time() - claims["iat"] >= TTL
            or claims["nonce"] != nonce
        ):
            raise InvalidLogin
        return uid, _name_hint(claims.get("name"))

    def verify(self, browser: str, id_token: str) -> tuple[int, str, str]:
        with self._lock:
            attempt = self._active(browser)
            if attempt.telegram_id is not None:
                raise InvalidLogin
        # A key refresh can involve network IO. Recheck after releasing the lock.
        uid, name = self._identity(id_token, attempt.value)
        with self._lock:
            if self._active(browser) is not attempt:
                raise InvalidLogin
            return uid, name, self._issue(browser, uid)

    @contextmanager
    def claim(self, browser: str, ticket: str) -> Iterator[int]:
        with self._lock:
            attempt = self._active(browser)
            if (
                attempt.telegram_id is None
                or not ticket.isascii()
                or not secrets.compare_digest(ticket, attempt.value)
            ):
                raise InvalidLogin
            attempt.busy = True
        try:
            yield attempt.telegram_id
        except BaseException:
            # A rejected team code or nickname can be corrected until expiry.
            with self._lock:
                attempt.busy = False
            raise
        else:
            with self._lock:
                if self._attempts.get(browser) is attempt:
                    del self._attempts[browser]
