"""Application limits. Read overrides once when the application starts."""

import os

from pydantic import BaseModel, ConfigDict, PositiveInt


class Limits(BaseModel):
    model_config = ConfigDict(frozen=True)

    max_teams: PositiveInt = 100
    max_members: PositiveInt = 100
    max_cards: PositiveInt = 100
    teams_per_hour: PositiveInt = 5
    joins_per_minute: PositiveInt = 30
    cards_per_minute: PositiveInt = 10
    votes_per_minute: PositiveInt = 120
    rounds_per_hour: PositiveInt = 10
    stats_per_minute: PositiveInt = 5
    events_per_minute: PositiveInt = 60
    telegram_per_minute: PositiveInt = 15

    @classmethod
    def from_env(cls):
        overrides = {}
        for field in cls.model_fields:
            value = os.getenv(f"RETRO_{field.upper()}")
            if value is not None:
                overrides[field] = value
        return cls.model_validate(overrides)
