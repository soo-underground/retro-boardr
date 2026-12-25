"""Prepare a mounted data directory before starting the unprivileged server."""

import os
import sys


def main() -> None:
    # Some platforms mount a fresh volume owned by root, hiding the image directory.
    # Compose starts directly as 10001 and needs no extra capabilities.
    if os.geteuid() == 0:
        os.chown("/app/data", 10001, 10001, follow_symlinks=False)
        os.setgroups([])
        os.setgid(10001)
        os.setuid(10001)
    os.umask(0o077)
    os.execv(
        sys.executable,
        [
            sys.executable,
            "-m",
            "uvicorn",
            "backend.main:app",
            "--host",
            "0.0.0.0",
            "--port",
            os.getenv("PORT") or "8080",
            "--workers",
            "1",
            "--no-access-log",
        ],
    )


if __name__ == "__main__":
    main()
