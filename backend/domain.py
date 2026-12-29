"""Voting rules and the public snapshot shared by all clients."""

from collections import Counter
from collections.abc import Iterable
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

Choice = Literal["like", "dislike"]
Category = Literal["problem", "good", "idea"]
CardText = Annotated[str, Field(min_length=1, max_length=500, pattern=r"^[^\x00]+$")]
_card_text = TypeAdapter(CardText, config=ConfigDict(str_strip_whitespace=True))


def validate_card_text(value: str) -> str:
    """Apply the same text rules to bot messages as to browser submissions."""
    return _card_text.validate_python(value)


class Team(BaseModel):
    id: int
    name: str
    code: str
    ownerId: int
    round: int
    forced: bool = False


class User(BaseModel):
    id: int
    name: str


class Member(User):
    remaining: int


class Card(BaseModel):
    id: int
    text: str
    category: Category = "problem"
    problemId: int | None = Field(default=None, exclude_if=lambda value: value is None)
    authorId: int
    createdAt: str
    vote: Choice | None = None
    likes: int | None = None


class TelegramStatus(BaseModel):
    bot: str
    linked: bool = False
    enabled: bool = False
    webLogin: bool = Field(default=False, exclude_if=lambda enabled: not enabled)


class State(BaseModel):
    team: Team | None = None
    me: User | None = None
    telegram: TelegramStatus | None = None
    members: list[Member] = Field(default_factory=list)
    cards: list[Card] = Field(default_factory=list)
    initialDeckDone: bool = False
    pendingMatchIds: list[int] = Field(default_factory=list)
    ready: bool = False
    meetingNeeded: bool | None = None

    def finished_decks(self) -> set[int]:
        """A sole author with nothing to rate finishes when the team finishes."""
        if not self.cards:
            return set()
        done = {m.id for m in self.members if m.remaining == 0}
        if len(done) == len(self.members) and len(done) >= 2:
            return done
        return {uid for uid in done if any(c.authorId != uid for c in self.cards)}


def snapshot(
    team: Team,
    viewer_id: int,
    users: list[User],
    cards: list[Card],
    votes: Iterable[tuple[int, int, Choice]],
    unclaimed: frozenset[int] = frozenset(),
    *,
    former_likes: dict[int, int] | None = None,
) -> State:
    """A user owes one vote on every other person's card, including new ones."""
    done = Counter(card.authorId for card in cards)
    likes: Counter[int] = Counter(former_likes)
    mine: dict[int, Choice] = {}
    for voter_id, card_id, choice in votes:
        done[voter_id] += 1
        if choice == "like":
            likes[card_id] += 1
        if voter_id == viewer_id:
            mine[card_id] = choice

    members = [
        Member(id=u.id, name=u.name, remaining=len(cards) - done[u.id]) for u in users
    ]
    all_voted = len(users) >= 2 and all(m.remaining == 0 for m in members)
    ready = bool(cards) and (team.forced or all_voted)
    meeting_needed = None
    if ready:
        # An early discussion can reveal support, but silence is inconclusive.
        if any(c.category in ("problem", "idea") and likes[c.id] for c in cards):
            meeting_needed = True
        elif all_voted:
            meeting_needed = False
    return State(
        team=team,
        me=next(u for u in users if u.id == viewer_id),
        members=members,
        pendingMatchIds=[
            card.id
            for card in cards
            if card.authorId == viewer_id and card.id in unclaimed and likes[card.id]
        ],
        cards=[
            card.model_copy(
                update={
                    "vote": mine.get(card.id),
                    "likes": likes[card.id] if ready else None,
                }
            )
            for card in cards
        ],
        ready=ready,
        meetingNeeded=meeting_needed,
    )
