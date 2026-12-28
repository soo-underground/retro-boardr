"""Telegram OIDC verification and the one-use browser challenge lifecycle."""

from json import JSONDecodeError
from time import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from backend import web_login
from backend.web_login import InvalidLogin, LoginUnavailable, WebLogin

ACCOUNT = 8_000_000_001
CLIENT = "123456"


def id_token(key, nonce, account=ACCOUNT, *, alg="RS256", kid="test", **overrides):
    now = int(time())
    claims = {
        "iss": "https://oauth.telegram.org",
        "aud": CLIENT,
        "iat": now,
        "exp": now + 300,
        "nonce": nonce,
        "sub": str(account + 100),
        "id": account,
        "name": "Луна",
        **overrides,
    }
    return jwt.encode(
        {k: v for k, v in claims.items() if v is not None},
        key,
        algorithm=alg,
        headers={"kid": kid},
    )


def test_verified_identity_uses_telegram_id_and_sanitizes_name(key):
    login = WebLogin(CLIENT)
    nonce = login.begin("web")
    token = id_token(key, nonce, name=" \x00Аня\u202e\n" + "я" * 100)
    uid, name, ticket = login.verify("web", token)
    assert uid == ACCOUNT and name == "Аня" + "я" * 29
    with pytest.raises(InvalidLogin):
        login.verify("web", token)
    with pytest.raises(InvalidLogin), login.claim("web", nonce):
        pass
    with pytest.raises(ValueError), login.claim("web", ticket) as restored:
        assert restored == ACCOUNT
        with pytest.raises(InvalidLogin), login.claim("web", ticket):
            pass
        raise ValueError("name already in use")
    with login.claim("web", ticket) as restored:
        assert restored == ACCOUNT
    with pytest.raises(InvalidLogin), login.claim("web", ticket):
        pass


@pytest.mark.parametrize(
    "fields",
    [
        {"iss": "https://example.org"},
        {"aud": "other"},
        {"aud": [CLIENT]},
        {"sub": None},
        {"sub": " "},
        {"exp": 0},
        {"iat": int(time()) - 301},
        {"iat": int(time()) + 3600},
        {"id": None},
        {"id": True},
        {"id": str(ACCOUNT)},
        {"id": 0},
        {"id": 2**52},
        {"kid": ""},
        {"kid": "unknown"},
        {"alg": "RS512"},
    ],
)
def test_invalid_telegram_claims_or_header(key, fields):
    login = WebLogin(CLIENT)
    token = id_token(key, login.begin("web"), **fields)
    with pytest.raises(InvalidLogin):
        login.verify("web", token)


def test_wrong_signature_nonce_and_malformed_input(key):
    login = WebLogin(CLIENT)
    nonce = login.begin("web")
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    for token in (
        "bad",
        id_token(other, nonce),
        id_token(key, "other"),
        id_token(key, None),
    ):
        with pytest.raises(InvalidLogin):
            login.verify("web", token)


@pytest.mark.parametrize(
    "error", [jwt.PyJWKClientConnectionError(), JSONDecodeError("not JSON", "", 0)]
)
def test_unavailable_signing_keys_allow_retry(key, monkeypatch, error):
    def offline(self):
        raise error

    login = WebLogin(CLIENT)
    token = id_token(key, login.begin("web"), name=None)
    with monkeypatch.context() as patch:
        patch.setattr(jwt.PyJWKClient, "fetch_data", offline)
        with pytest.raises(LoginUnavailable):
            login.verify("web", token)
    assert login.verify("web", token)[:2] == (ACCOUNT, "")


def test_new_challenge_or_logout_during_key_refresh(key, monkeypatch):
    login = WebLogin(CLIENT)
    token = id_token(key, login.begin("web"))
    other = id_token(key, login.begin("web"))
    with pytest.raises(InvalidLogin):
        login.verify("web", token)
    original = login._identity

    def logout(*args):
        login.discard("web")
        return original(*args)

    monkeypatch.setattr(login, "_identity", logout)
    with pytest.raises(InvalidLogin):
        login.verify("web", other)


def test_challenge_and_ticket_expire_separately(key, monkeypatch):
    login = WebLogin(CLIENT)
    now = 0
    monkeypatch.setattr(web_login, "monotonic", lambda: now)
    expired = id_token(key, login.begin("web"))
    now += web_login.TTL
    with pytest.raises(InvalidLogin):
        login.verify("web", expired)
    ticket = login.verify("web", id_token(key, login.begin("web")))[2]
    now += web_login.TTL
    with pytest.raises(InvalidLogin), login.claim("web", ticket):
        pass


def test_finishing_a_claim_preserves_a_newer_challenge(key):
    login = WebLogin(CLIENT)
    ticket = login.verify("web", id_token(key, login.begin("web")))[2]
    with login.claim("web", ticket):
        nonce = login.begin("web")
    assert login.verify("web", id_token(key, nonce))[0] == ACCOUNT


def test_challenge_limit_evicts_oldest_first(key, monkeypatch):
    monkeypatch.setattr(web_login, "MAX_PENDING", 2)
    login = WebLogin(CLIENT)
    old = id_token(key, login.begin("old"))
    new = id_token(key, login.begin("new"))
    login.begin("last")
    with pytest.raises(InvalidLogin):
        login.verify("old", old)
    assert login.verify("new", new)[0] == ACCOUNT
