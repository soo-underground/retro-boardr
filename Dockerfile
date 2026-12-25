FROM docker.io/library/node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.config.mjs ./
COPY frontend/ ./frontend/
RUN npm run build

FROM ghcr.io/astral-sh/uv:0.13.10@sha256:a3ea1357342c1a4bf9a0c53a3deb1b55379aefa037338d8113d5771efa01774f AS uv
FROM docker.io/library/python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7 AS python-base
WORKDIR /app

FROM python-base AS dependencies
COPY --from=uv /uv /usr/local/bin/uv
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --locked --no-dev --no-build --no-python-downloads --no-cache

FROM python-base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    RETRO_DB_PATH=/app/data/retro.db \
    RETRO_STATIC_DIR=/app/dist
RUN install -d -m 0700 -o 10001 -g 10001 /app/data
COPY --from=dependencies /app/.venv ./.venv
COPY --from=frontend /app/dist ./dist
COPY backend/ ./backend/
USER 10001:10001
EXPOSE 8080
CMD ["sh", "-c", "exec /app/.venv/bin/python -m uvicorn backend.main:app --host 0.0.0.0 --port \"${PORT:-8080}\" --workers 1 --no-access-log"]
