"""Local signing keys for the Telegram web login tests."""

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa


@pytest.fixture(scope="module")
def key():
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    keys = [{"kid": "test", "alg": "RS256", **public}]
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(jwt.PyJWKClient, "fetch_data", lambda self: {"keys": keys})
        yield private
