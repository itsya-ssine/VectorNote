"""Drafting flashcards in the background."""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.fakes import FakeLLM
from vectornote.api.app import create_app
from vectornote.api.deps import get_service, get_settings
from vectornote.config import Settings
from vectornote.embeddings.hashing import HashingEmbedder
from vectornote.generation import OllamaUnavailableError
from vectornote.service import RagService

SUBJECTS = ("mutex", "semaphore", "scheduler", "pipeline")


class SteppedLLM(FakeLLM):
    """Writes a card about the passage, once per `allow()`."""

    def __init__(self) -> None:
        super().__init__()
        self._steps = threading.Semaphore(0)
        self.asked = threading.Semaphore(0)

    def allow(self, passages: int = 1) -> None:
        self._steps.release(passages)

    def complete_json(self, messages: Any, schema: Any, max_tokens: int | None = None) -> Any:
        self.asked.release()
        assert self._steps.acquire(timeout=10)
        if self.error:
            raise self.error
        subject = next(s for s in SUBJECTS if s in messages[-1]["content"])
        quote = f"The {subject} protects shared memory from concurrent writers."
        card = {
            "quote": quote,
            "question": f"What is a {subject} for?",
            "answer": "It protects shared memory from concurrent writers.",
        }
        return {"cards": [card, card | {"quote": "Invented by the model, all of it."}]}


@pytest.fixture
def llm() -> Iterator[SteppedLLM]:
    fake = SteppedLLM()
    yield fake
    fake.allow(100)  # no thread is left waiting


@pytest.fixture
def service(tmp_path: Path, llm: SteppedLLM) -> RagService:
    data = tmp_path / "data"
    data.mkdir()
    for subject in SUBJECTS:
        text = f"The {subject} protects shared memory from concurrent writers. "
        (data / f"{subject}.md").write_text(text + f"More about the {subject}. " * 10)
    settings = Settings(
        data_dir=data,
        chroma_dir=tmp_path / "db",
        cards_dir=tmp_path / "cards",
        embedding_model="hashing",
    )
    service = RagService(settings, embedder=HashingEmbedder(), llm=llm)
    list(service.ingest_directory(data))
    return service


@pytest.fixture
def client(service: RagService) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_service] = lambda: service
    app.dependency_overrides[get_settings] = lambda: service.settings
    return TestClient(app)


def _wait(client: TestClient, **expected: object) -> dict[str, Any]:
    """The progress, once it has these values."""
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        run: dict[str, Any] = client.get("/cards/generate").json()
        if expected.items() <= run.items():
            return run
        time.sleep(0.01)
    raise AssertionError(f"still {run}")


def test_cards_are_saved_while_it_runs(client: TestClient, llm: SteppedLLM) -> None:
    assert client.get("/cards/generate").json() is None
    assert client.delete("/cards/generate").json() is None
    r = client.post("/cards/generate", json={"count": 2})
    assert r.status_code == 202
    assert (r.json()["state"], r.json()["made"], r.json()["model"]) == ("running", 0, "qwen2.5:7b")
    assert client.post("/cards/generate", json={}).status_code == 409

    llm.allow()
    _wait(client, made=1, state="running")
    assert len(client.get("/cards", params={"status": "draft"}).json()) == 1
    llm.allow()
    run = _wait(client, state="done")
    assert (run["made"], run["passages"], run["rejected"]) == (2, 2, {"quote not found": 2})
    assert run["finished_at"] and run["error"] is None and run["missing_model"] is None

    llm.allow(10)
    assert client.post("/cards/generate", json={"count": 10}).status_code == 202
    assert _wait(client, state="done")["made"] == 2  # only two subjects were left
    questions = [card["question"] for card in client.get("/cards").json()]
    assert len(questions) == len(set(questions)) == len(SUBJECTS)


def test_stopping_keeps_the_cards(client: TestClient, llm: SteppedLLM) -> None:
    client.post("/cards/generate", json={"count": 4})
    assert llm.asked.acquire(timeout=10)
    assert client.delete("/cards/generate").json()["state"] == "stopping"
    assert client.post("/cards/generate", json={}).status_code == 409
    llm.allow(10)
    assert _wait(client, state="stopped")["made"] == 1
    assert len(client.get("/cards").json()) == 1


@pytest.mark.parametrize(
    ("error", "message"),
    [(OllamaUnavailableError("Ollama is down"), "Ollama is down"), (KeyError("x"), "log")],
)
def test_a_failure_is_reported_and_does_not_block(
    client: TestClient, llm: SteppedLLM, error: Any, message: str
) -> None:
    client.post("/cards/generate", json={"count": 4})
    llm.allow()
    _wait(client, made=1)
    llm.error = error
    llm.allow()
    assert message in _wait(client, state="failed", made=1)["error"]
    llm.error = None
    llm.allow(10)
    assert client.post("/cards/generate", json={"count": 1}).status_code == 202
    _wait(client, state="done")


def test_problems_known_at_the_start_are_errors(
    client: TestClient, service: RagService, llm: SteppedLLM
) -> None:
    for count in (0, 101):
        assert client.post("/cards/generate", json={"count": count}).status_code == 422
    llm.error = OllamaUnavailableError("Ollama is down")
    assert client.post("/cards/generate", json={}).status_code == 503
    for subject in SUBJECTS:
        service.delete_document(f"{subject}.md")
    r = client.post("/cards/generate", json={})
    assert r.status_code == 422 and "no indexed documents" in r.json()["detail"]
    assert client.get("/cards/generate").json() is None


def test_the_chosen_files_and_the_smaller_model(client: TestClient, llm: SteppedLLM) -> None:
    llm.installed = ["llama3.2:3b"]
    llm.allow(10)
    client.post("/cards/generate", json={"sources": ["mutex.md"]})
    run = _wait(client, state="done", made=1)
    assert (run["model"], run["missing_model"]) == ("llama3.2:3b", "qwen2.5:7b")


def test_a_file_moved_during_the_run_keeps_its_cards(
    client: TestClient, service: RagService, llm: SteppedLLM
) -> None:
    client.post("/cards/generate", json={"sources": ["mutex.md", "pipeline.md"]})
    assert llm.asked.acquire(timeout=10)  # the passages were read before the moves
    service.move_document("mutex.md", "Systems")
    service.move_document("Systems/mutex.md", "Kernel")
    service.move_document("pipeline.md", "Systems")
    llm.allow(10)
    _wait(client, state="done")
    sources = {card["source"] for card in client.get("/cards").json()}
    assert sources == {"Kernel/mutex.md", "Systems/pipeline.md"}
