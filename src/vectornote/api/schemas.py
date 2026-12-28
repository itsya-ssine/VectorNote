"""Request and response models for the HTTP API."""

from __future__ import annotations

from pydantic import BaseModel, Field

from vectornote.cards import CardStatus, SavedCard
from vectornote.chats import MAX_TITLE_CHARS, SavedMessage
from vectornote.models import ChatTurn


class HealthResponse(BaseModel):
    status: str
    version: str


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=5, ge=1, le=20)
    sources: list[str] | None = None
    mode: str | None = None
    history: list[ChatTurn] = Field(default_factory=list, max_length=40)
    model: str | None = Field(default=None, min_length=1, max_length=200)


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=10, ge=1, le=50)
    sources: list[str] | None = None
    mode: str | None = None


class SearchHit(BaseModel):
    number: int
    source: str
    page: int
    text: str
    score: float


class ModelsResponse(BaseModel):
    """`problem` says why nothing can be answered right now (Ollama down); else it is null."""

    default: str
    installed: list[str]
    problem: str | None = None


class SaveChatRequest(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_TITLE_CHARS)
    messages: list[SavedMessage] = Field(min_length=1, max_length=5000)


class CardInfo(SavedCard):
    check_numbers: bool  # has a formula or large number: compare it with the page


class GenerateCardsRequest(BaseModel):
    count: int = Field(default=20, ge=1, le=100)
    sources: list[str] | None = None  # None: every document
    model: str | None = Field(default=None, min_length=1, max_length=200)


class UpdateCardRequest(BaseModel):
    """Only what is given changes."""

    status: CardStatus | None = None
    question: str | None = Field(default=None, max_length=2000, pattern=r"\S")
    answer: str | None = Field(default=None, max_length=2000, pattern=r"\S")


class ReviewRequest(BaseModel):
    rating: int = Field(ge=1, le=4)  # 1 again, 2 hard, 3 good, 4 easy


class SourceRef(BaseModel):
    number: int
    source: str
    page: int
    snippet: str
    score: float


class AskResponse(BaseModel):
    answer: str
    answered: bool
    standalone_question: str
    cited: bool
    sources: list[SourceRef]


class DocumentInfo(BaseModel):
    name: str
    course: str | None  # the first folder of the name; None: not in a course
    size_bytes: int | None  # None: indexed, but the file is not in the data directory
    chunks: int  # 0: not indexed yet, so not searchable


class IngestResponse(BaseModel):
    filename: str
    status: str
    chunks_added: int


class IndexedFile(BaseModel):
    filename: str
    status: str
    chunks_added: int
    error: str | None = None


class MoveRequest(BaseModel):
    name: str = Field(min_length=1, max_length=2000)
    course: str | None = Field(max_length=200)  # None: out of any course


class MoveResponse(BaseModel):
    filename: str  # the new name


class DeleteResponse(BaseModel):
    filename: str
    chunks_removed: int
