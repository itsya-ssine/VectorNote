"""The model list, the per-question model, and search without the model."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from tests.fakes import FakeLLM
from vectornote.api.app import create_app
from vectornote.api.deps import get_service, get_settings
from vectornote.config import Settings
from vectornote.generation import OllamaClient, OllamaError, OllamaUnavailableError
from vectornote.models import ChatTurn
from vectornote.service import RagService


def client_for(response: httpx.Response) -> OllamaClient:
    return OllamaClient("http://ollama", "m", transport=httpx.MockTransport(lambda _: response))


def test_only_local_chat_models_are_listed() -> None:
    models = [
        {"name": "qwen2.5:3b", "details": {"family": "qwen2"}},
        {"name": "llama3.2:3b", "capabilities": ["completion", "tools"]},
        {"name": "nomic-embed-text:latest", "details": {"family": "nomic-bert"}},
        {"name": "embedder:latest", "capabilities": ["embedding"]},
        {"name": "big:120b", "remote_host": "https://ollama.com:443"},
        {"name": "gpt-oss:120b-cloud", "details": None},
    ]
    client = client_for(httpx.Response(200, json={"models": models}))
    assert client.list_models() == ["llama3.2:3b", "qwen2.5:3b"]


def test_model_list_problems_are_ollama_errors() -> None:
    with pytest.raises(OllamaError, match="500"):
        client_for(httpx.Response(500)).list_models()
    with pytest.raises(OllamaError, match="unreadable"):
        client_for(httpx.Response(200, text="<html>")).list_models()

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    down = OllamaClient("http://ollama", "m", transport=httpx.MockTransport(refuse))
    with pytest.raises(OllamaUnavailableError, match="ollama serve"):
        down.list_models()


def test_with_model_changes_only_the_model() -> None:
    sent: list[bytes] = []

    def reply(request: httpx.Request) -> httpx.Response:
        sent.append(request.content)
        return httpx.Response(200, json={"message": {"content": "ok"}})

    client = OllamaClient("http://ollama", "a", timeout=7, transport=httpx.MockTransport(reply))
    other = client.with_model("b")
    assert (client.model, other.model, other.timeout) == ("a", "b", 7)
    other.complete([{"role": "user", "content": "hi"}])
    assert b'"b"' in sent[0]


@pytest.fixture
def llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def client(tmp_path: Path, llm: FakeLLM) -> TestClient:
    settings = Settings(
        data_dir=tmp_path / "data",
        chroma_dir=tmp_path / "db",
        embedding_model="hashing",
        ollama_url="http://127.0.0.1:1",
        min_relevance=0.0,
    )
    service = RagService(settings, llm=llm)
    service.ingest_upload("os.txt", b"A mutex gives mutual exclusion in a critical section.")
    service.ingest_upload("net.txt", b"A subnet mask splits an address into two parts.")
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_service] = lambda: service
    return TestClient(app)


def test_models_endpoint_explains_that_ollama_is_down(client: TestClient) -> None:
    body = client.get("/models").json()
    assert body["installed"] == []
    assert body["default"] == "llama3.2:3b"
    assert "ollama serve" in body["problem"]


@pytest.mark.parametrize("path", ["/ask", "/ask/stream"])
def test_a_question_can_use_another_model(client: TestClient, llm: FakeLLM, path: str) -> None:
    assert client.post(path, json={"question": "What is a mutex?"}).status_code == 200
    assert llm.models == []
    body = {"question": "What is a mutex?", "model": "qwen2.5:3b"}
    assert client.post(path, json=body).status_code == 200
    assert llm.models == ["qwen2.5:3b"]


def test_search_returns_passages_without_calling_the_model(
    client: TestClient, llm: FakeLLM
) -> None:
    hits = client.post("/search", json={"query": "mutex critical section"}).json()
    assert hits[0]["number"] == 1
    assert (hits[0]["source"], hits[0]["page"]) == ("os.txt", 1)
    assert hits[0]["text"].startswith("A mutex")
    assert llm.used == []


def test_search_honours_the_source_filter(client: TestClient) -> None:
    only = {"query": "mutex", "sources": ["net.txt"]}
    assert {h["source"] for h in client.post("/search", json=only).json()} == {"net.txt"}
    assert client.post("/search", json={"query": "mutex", "sources": []}).json() == []


def test_search_validates_its_input(client: TestClient) -> None:
    assert client.post("/search", json={"query": "   "}).status_code == 422
    assert client.post("/search", json={"query": "x", "mode": "magic"}).status_code == 422


def test_the_rewrite_uses_the_chosen_model_too(client: TestClient, llm: FakeLLM) -> None:
    history = [ChatTurn(role="user", content="What is a mutex?").model_dump()]
    body = {"question": "Explain that more", "history": history, "model": "other"}
    assert client.post("/ask", json=body).status_code == 200
    assert llm.rewrite_calls and llm.models == ["other"]
