"""HTTP routes."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from functools import partial
from typing import Annotated

from fastapi import APIRouter, Depends, Form, HTTPException, Path, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool

from vectornote import __version__
from vectornote.api.deps import get_cards, get_chats, get_service, get_settings
from vectornote.api.schemas import (
    AskRequest,
    AskResponse,
    CardInfo,
    DeleteResponse,
    DocumentInfo,
    GenerateCardsRequest,
    HealthResponse,
    IndexedFile,
    IngestResponse,
    ModelsResponse,
    MoveRequest,
    MoveResponse,
    ReviewRequest,
    SaveChatRequest,
    SearchHit,
    SearchRequest,
    SourceRef,
    UpdateCardRequest,
)
from vectornote.api.limits import too_large_detail
from vectornote.cards import (
    AlreadyRunningError,
    CardRun,
    CardStatus,
    CardStore,
    NotApprovedError,
    SavedCard,
    has_fragile_numbers,
)
from vectornote.chats import ChatStore, ChatSummary, SavedChat
from vectornote.config import Settings
from vectornote.generation import OllamaClient, OllamaError
from vectornote.ingestion.loaders import DocumentLoadError, UnsupportedFileTypeError
from vectornote.models import AskResult
from vectornote.service import AskEvent, QueryEvent, RagService, TokenEvent

router = APIRouter()

SettingsDep = Annotated[Settings, Depends(get_settings)]
ServiceDep = Annotated[RagService, Depends(get_service)]
ChatsDep = Annotated[ChatStore, Depends(get_chats)]
CardsDep = Annotated[CardStore, Depends(get_cards)]
CardId = Annotated[int, Path(ge=1, le=2**63 - 1)]
ChatId = Annotated[str, Path(pattern=r"^[A-Za-z0-9-]{1,64}$")]


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok", version=__version__)


@router.get("/documents", response_model=list[DocumentInfo])
def list_documents(service: ServiceDep) -> list[DocumentInfo]:
    """List the files in the data directory (and its folders) and everything indexed."""
    return [
        DocumentInfo(name=d.name, course=d.course, size_bytes=d.size_bytes, chunks=d.chunks)
        for d in service.documents()
    ]


@router.post("/documents/index", response_model=list[IndexedFile])
def index_documents(service: ServiceDep, settings: SettingsDep) -> list[IndexedFile]:
    """Index new and changed files that were copied into the data directory by hand."""
    if not settings.data_dir.is_dir():
        return []
    return [
        IndexedFile(
            filename=r.source, status=r.status, chunks_added=r.chunks_added, error=r.error
        )
        for r in service.ingest_directory(settings.data_dir)
    ]


@router.post("/documents/move", response_model=MoveResponse)
def move_document(body: MoveRequest, service: ServiceDep) -> MoveResponse:
    """Move a file to another course and index it under its new name."""
    try:
        return MoveResponse(filename=service.move_document(body.name, body.course))
    except (ValueError, DocumentLoadError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"No file named '{body.name}'") from exc
    except FileExistsError as exc:
        detail = f"There is already a document named '{exc}'"
        raise HTTPException(status_code=409, detail=detail) from exc


@router.delete("/documents/{name:path}", response_model=DeleteResponse)
def delete_document(name: str, service: ServiceDep) -> DeleteResponse:
    """Remove a file from the data directory and drop its chunks from the index."""
    try:
        removed = service.delete_document(name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"No document named '{name}'") from exc
    return DeleteResponse(filename=name, chunks_removed=removed)


@router.get("/files/{name:path}", response_class=FileResponse)
def get_file(name: str, service: ServiceDep) -> FileResponse:
    """The original file of a document, for the viewer. Text is sent as plain text."""
    try:
        path = service.document_file(name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"No file named '{name}'") from exc
    is_pdf = path.suffix.lower() == ".pdf"
    return FileResponse(
        path,
        media_type="application/pdf" if is_pdf else "text/plain; charset=utf-8",
        headers={
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
            # Other websites cannot embed a document, or find out that it exists.
            "Cross-Origin-Resource-Policy": "same-origin",
        },
    )


@router.post("/ingest", response_model=IngestResponse)
def ingest(
    file: UploadFile,
    service: ServiceDep,
    settings: SettingsDep,
    course: Annotated[str | None, Form(max_length=200)] = None,
) -> IngestResponse:
    """Upload a PDF, Markdown or text file and index it, in a course if one is given.

    Files over `VECTORNOTE_MAX_UPLOAD_MB` are refused with 413 (usually already by
    `UploadSizeLimit`, from the Content-Length; this catches uploads that do not declare one).
    """
    content = file.file.read(settings.max_upload_bytes + 1)
    if len(content) > settings.max_upload_bytes:
        raise HTTPException(status_code=413, detail=too_large_detail(settings.max_upload_mb))
    try:
        result = service.ingest_upload(file.filename or "upload", content, course)
    except UnsupportedFileTypeError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    except (ValueError, DocumentLoadError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return IngestResponse(
        filename=result.source, status=result.status, chunks_added=result.chunks_added
    )


@router.get("/models", response_model=ModelsResponse)
def list_models(settings: SettingsDep) -> ModelsResponse:
    """The models that can answer, and whether Ollama is reachable at all."""
    client = OllamaClient(settings.ollama_url, settings.llm_model)
    try:
        return ModelsResponse(default=settings.llm_model, installed=client.list_models())
    except OllamaError as exc:
        return ModelsResponse(default=settings.llm_model, installed=[], problem=str(exc))


@router.post("/search", response_model=list[SearchHit])
def search(body: SearchRequest, service: ServiceDep) -> list[SearchHit]:
    """The most relevant passages, best first, without asking the model (fast)."""
    try:
        results = service.search(body.query, body.top_k, body.sources, mode=body.mode)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return [
        SearchHit(
            number=number,
            source=r.chunk.source,
            page=r.chunk.page,
            text=r.chunk.text,
            score=r.vector_score if r.vector_score is not None else r.score,
        )
        for number, r in enumerate(results, start=1)
    ]


@router.get("/chats", response_model=list[ChatSummary])
def list_chats(chats: ChatsDep) -> list[ChatSummary]:
    """Saved conversations without their messages, the most recent first."""
    return chats.list()


@router.get("/chats/{chat_id}", response_model=SavedChat)
def get_chat(chat_id: ChatId, chats: ChatsDep) -> SavedChat:
    chat = chats.get(chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="This conversation no longer exists.")
    return chat


@router.put("/chats/{chat_id}", response_model=ChatSummary)
def save_chat(chat_id: ChatId, body: SaveChatRequest, chats: ChatsDep) -> ChatSummary:
    """Create or replace a conversation. The client chooses the ID, so a retry is harmless."""
    return chats.save(chat_id, body.title, body.messages)


@router.delete("/chats/{chat_id}", status_code=204)
def delete_chat(chat_id: ChatId, chats: ChatsDep) -> None:
    if not chats.delete(chat_id):
        raise HTTPException(status_code=404, detail="This conversation no longer exists.")


def _card_info(card: SavedCard | None) -> CardInfo:
    if card is None:
        raise HTTPException(status_code=404, detail="This card no longer exists.")
    return CardInfo(**card.model_dump(), check_numbers=has_fragile_numbers(card))


@router.get("/cards", response_model=list[CardInfo])
def list_cards(
    cards: CardsDep, status: CardStatus | None = None, course: str | None = None
) -> list[CardInfo]:
    """Saved flashcards, the oldest first. `status=draft` are those waiting for approval."""
    return [_card_info(card) for card in cards.list(status, course)]


@router.get("/cards/due", response_model=list[CardInfo])
def list_due_cards(cards: CardsDep, course: str | None = None) -> list[CardInfo]:
    """The approved cards to review now, including a limited number of new ones per day."""
    return [_card_info(card) for card in cards.due(course)]


@router.post("/cards/generate", response_model=CardRun, status_code=202)
def generate_cards(body: GenerateCardsRequest, service: ServiceDep) -> CardRun:
    """Start drafting cards in the background. They are saved as drafts, one passage at a time."""
    try:
        return service.start_cards(body.count, body.sources, body.model)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except AlreadyRunningError as exc:
        detail = "Cards are being made already. Wait for them, or stop that first."
        raise HTTPException(status_code=409, detail=detail) from exc
    except OllamaError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/cards/generate", response_model=CardRun | None)
def get_card_run(service: ServiceDep) -> CardRun | None:
    """The progress of the current or last run; null if there was none since the API started."""
    return service.card_jobs.current()


# Before `/cards/{card_id}`, which would take "generate" for an ID.
@router.delete("/cards/generate", response_model=CardRun | None)
def stop_card_run(service: ServiceDep) -> CardRun | None:
    """Stop once the model is done with the current passage. The cards made so far are kept."""
    return service.card_jobs.stop()


@router.patch("/cards/{card_id}", response_model=CardInfo)
def update_card(card_id: CardId, body: UpdateCardRequest, cards: CardsDep) -> CardInfo:
    """Approve, reject or correct a card."""
    return _card_info(cards.update(card_id, body.status, body.question, body.answer))


@router.post("/cards/{card_id}/review", response_model=CardInfo)
def review_card(card_id: CardId, body: ReviewRequest, cards: CardsDep) -> CardInfo:
    """Record how well a card was remembered; `due` says when it comes back."""
    try:
        return _card_info(cards.review(card_id, body.rating))
    except NotApprovedError as exc:
        detail = "Approve this card before you review it."
        raise HTTPException(status_code=409, detail=detail) from exc


@router.delete("/cards/{card_id}", status_code=204)
def delete_card(card_id: CardId, cards: CardsDep) -> None:
    """Remove a card and its history. Reject it instead to never see the question again."""
    if not cards.delete(card_id):
        raise HTTPException(status_code=404, detail="This card no longer exists.")


def _response(result: AskResult) -> AskResponse:
    return AskResponse(
        answer=result.answer,
        answered=result.answered,
        standalone_question=result.standalone_question,
        cited=result.cited,
        sources=[
            SourceRef(
                number=c.number,
                source=c.source,
                page=c.page,
                snippet=c.snippet,
                score=c.score,
            )
            for c in result.citations
        ],
    )


@router.post("/ask", response_model=AskResponse)
def ask(body: AskRequest, service: ServiceDep) -> AskResponse:
    """Answer a question from the indexed documents, with numbered source citations."""
    try:
        result = service.ask(
            body.question, body.top_k, body.sources, body.mode, body.history, body.model
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except OllamaError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return _response(result)


def _sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _encode(event: AskEvent) -> str:
    if isinstance(event, TokenEvent):
        return _sse("token", {"text": event.text})
    if isinstance(event, QueryEvent):
        return _sse("query", {"question": event.question})
    return _sse("done", _response(event.result).model_dump())


@router.post("/ask/stream")
async def ask_stream(body: AskRequest, service: ServiceDep) -> StreamingResponse:
    """Same as `/ask`, as a Server-Sent Events stream.

    Events: `query` (`{"question"}`, only when a follow-up was rewritten), `token`
    (`{"text"}`, many), then `done` (the same JSON as `/ask`), or `error`
    (`{"detail"}`) if the model fails midway. Problems that exist before the first token
    (bad input, Ollama down, model missing) are normal HTTP errors, as for `/ask`.

    If the client disconnects, the model's stream is closed, which stops the generation.
    """
    events = service.ask_stream(
        body.question, body.top_k, body.sources, body.mode, body.history, body.model
    )
    advance = partial(next, events, None)  # blocking: always run in a worker thread
    try:
        first = await run_in_threadpool(advance)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except OllamaError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    async def generate() -> AsyncIterator[str]:
        # This must be an async generator: when the client goes away, Starlette cancels it
        # at the `await` below and the `finally` runs. A plain generator would just be
        # abandoned, leaving the model generating for nobody.
        try:
            event = first
            while event is not None:
                yield _encode(event)
                event = await run_in_threadpool(advance)
        except OllamaError as exc:
            yield _sse("error", {"detail": str(exc)})
        finally:
            events.close()

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
