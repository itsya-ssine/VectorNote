from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from vectornote.api.app import create_app
from vectornote.api.deps import get_settings
from vectornote.chats import ChatStore, SavedMessage
from vectornote.config import Settings

SOURCE = {"number": 1, "source": "os.pdf", "page": 3, "snippet": "A mutex...", "score": 0.8}
MESSAGES: list[dict[str, Any]] = [
    {"role": "user", "content": "Qu'est-ce qu'un mutex ?"},
    {"role": "assistant", "content": "Un verrou [1].", "sources": [SOURCE], "answered": True},
]


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: Settings(chats_dir=tmp_path / "chats")
    return TestClient(app)


def save(client: TestClient, chat_id: str, title: str = "Mutex") -> Any:
    return client.put(f"/chats/{chat_id}", json={"title": title, "messages": MESSAGES})


def test_listing_does_not_create_anything(client: TestClient, tmp_path: Path) -> None:
    assert client.get("/chats").json() == []
    assert client.get("/chats/abc").status_code == 404
    assert client.delete("/chats/abc").status_code == 404
    assert not (tmp_path / "chats").exists()


def test_a_chat_is_saved_and_read_back(client: TestClient) -> None:
    assert save(client, "abc").status_code == 200
    chat = client.get("/chats/abc").json()
    assert chat["title"] == "Mutex"
    assert [m["content"] for m in chat["messages"]] == [m["content"] for m in MESSAGES]
    assert chat["messages"][1]["sources"] == [SOURCE]
    assert "messages" not in client.get("/chats").json()[0]


def test_saving_again_replaces_and_moves_it_to_the_top(client: TestClient) -> None:
    created = save(client, "first").json()["created_at"]
    save(client, "second")
    again = save(client, "first", title="Renamed").json()
    assert again["created_at"] == created
    assert again["updated_at"] > created
    assert [(c["id"], c["title"]) for c in client.get("/chats").json()] == [
        ("first", "Renamed"),
        ("second", "Mutex"),
    ]


def test_a_deleted_chat_is_gone(client: TestClient) -> None:
    save(client, "abc")
    assert client.delete("/chats/abc").status_code == 204
    assert client.get("/chats").json() == []


@pytest.mark.parametrize("chat_id", ["a b", "a.b", "x" * 65])
def test_odd_ids_are_refused(client: TestClient, chat_id: str) -> None:
    assert save(client, chat_id).status_code == 422


def test_an_empty_chat_or_title_is_refused(client: TestClient) -> None:
    assert client.put("/chats/a", json={"title": "x", "messages": []}).status_code == 422
    assert client.put("/chats/a", json={"title": "", "messages": MESSAGES}).status_code == 422


def test_parallel_saves_are_all_kept(tmp_path: Path) -> None:
    store = ChatStore(tmp_path)
    message = SavedMessage(role="user", content="hi")
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda i: store.save(f"c{i}", "t", [message]), range(24)))
    assert len(store.list()) == 24
