"""Saved flashcards: approving, scheduling and the review history."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path

import fsrs
import pytest
from fastapi.testclient import TestClient

from vectornote.api.app import create_app
from vectornote.api.deps import get_settings
from vectornote.cards import CardDraft, CardStore, NotApprovedError
from vectornote.cards.store import NEW_PER_DAY
from vectornote.config import Settings
from vectornote.service import RagService

# Noon here, so that adding minutes does not cross midnight.
NOON = datetime.now().astimezone().replace(hour=12, minute=0, second=0, microsecond=0)


def _draft(number: int = 1, source: str = "os.md") -> CardDraft:
    return CardDraft(
        question=f"Question {number}?", answer="Answer", quote="Quote", source=source, page=1
    )


@pytest.fixture
def store(tmp_path: Path) -> CardStore:
    return CardStore(tmp_path / "cards", fsrs.Scheduler(enable_fuzzing=False))


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: Settings(cards_dir=tmp_path / "cards")
    return TestClient(app)


def _approved(store: CardStore, count: int = 1, source: str = "os.md") -> list[int]:
    ids = [card.id for card in store.add([_draft(n, source) for n in range(count)])]
    for card_id in ids:
        store.update(card_id, status="approved")
    return ids


def test_reading_creates_nothing(store: CardStore, tmp_path: Path) -> None:
    assert store.list() == [] and store.due() == [] and store.reviews(1) == []
    assert store.update(1, status="approved") is None and store.review(1, 3) is None
    assert not store.delete(1)
    store.rename_source("a", "b")
    assert not (tmp_path / "cards").exists()


def test_only_approved_cards_are_reviewed(store: CardStore) -> None:
    draft, rejected = store.add([_draft(1), _draft(2)])
    store.update(rejected.id, status="rejected")
    assert store.due() == []
    for card in (draft, rejected):
        with pytest.raises(NotApprovedError):
            store.review(card.id, 3)
        assert store.reviews(card.id) == []


def test_a_card_comes_back_later_each_time_it_is_known(store: CardStore) -> None:
    (card_id,) = _approved(store)
    now, waits = NOON, []
    for _ in range(5):
        assert [card.id for card in store.due(now=now)] == [card_id]
        card = store.review(card_id, 3, now)
        assert card is not None and card.due is not None
        assert store.due(now=card.due - timedelta(seconds=1)) == []
        waits.append(card.due - now)
        now = card.due
    assert waits[0] == timedelta(minutes=10)
    assert waits == sorted(waits) and waits[-1] > timedelta(days=20)

    forgotten = store.review(card_id, 1, now)
    assert forgotten is not None and forgotten.due == now + timedelta(minutes=10)
    history = store.reviews(card_id)
    assert [review.rating for review in history] == [3, 3, 3, 3, 3, 1]
    assert history[0].reviewed_at == NOON


def test_the_history_reproduces_the_schedule(store: CardStore) -> None:
    (card_id,) = _approved(store)
    now = NOON.astimezone(UTC)
    for rating in (3, 3, 1, 2, 4):
        card = store.review(card_id, rating, now)
        assert card is not None and card.due is not None
        now = card.due
    logs = [
        fsrs.ReviewLog(card_id, fsrs.Rating(r.rating), r.reviewed_at, None)
        for r in store.reviews(card_id)
    ]
    scheduler = fsrs.Scheduler(enable_fuzzing=False)
    assert scheduler.reschedule_card(fsrs.Card(card_id=card_id), logs).due == now


def test_new_cards_are_limited_per_day_and_come_last(store: CardStore) -> None:
    ids = _approved(store, NEW_PER_DAY + 5)
    assert [card.id for card in store.due(now=NOON)] == ids[:NEW_PER_DAY]
    store.review(ids[0], 1, NOON)
    later = NOON + timedelta(minutes=5)
    assert [card.id for card in store.due(now=later)] == [ids[0], *ids[1:NEW_PER_DAY]]
    tomorrow = NOON + timedelta(days=1)
    assert len(store.due(now=tomorrow)) == 1 + NEW_PER_DAY


def test_cards_are_filtered_by_course(store: CardStore) -> None:
    (card_id,) = _approved(store, source="C_1/os.md")
    _approved(store, source="Cx1/os.md")
    assert [card.id for card in store.list(course="C_1")] == [card_id]
    assert [card.id for card in store.due("C_1")] == [card_id]


def test_deleting_a_card_deletes_its_reviews(store: CardStore) -> None:
    (card_id,) = _approved(store)
    store.review(card_id, 3)
    assert store.delete(card_id) and store.reviews(card_id) == []
    assert _approved(store) != [card_id]  # an ID is not used again


def test_parallel_reviews_are_all_kept(store: CardStore) -> None:
    (card_id,) = _approved(store)
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda _: store.review(card_id, 3), range(16)))
    assert len(store.reviews(card_id)) == 16


def test_cards_follow_a_moved_document(tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    (data / "os.md").write_text("A mutex protects a critical section.")
    service = RagService(
        Settings(
            data_dir=data,
            chroma_dir=tmp_path / "db",
            cards_dir=tmp_path / "cards",
            embedding_model="hashing",
        )
    )
    list(service.ingest_directory(data))
    service.cards.add([_draft(), _draft(2, "other.md")])
    service.move_document("os.md", "Systems")
    assert [card.source for card in service.cards.list()] == ["Systems/os.md", "other.md"]


def test_the_api_from_draft_to_review(client: TestClient, store: CardStore) -> None:
    draft = _draft().model_copy(update={"answer": "About 385x1024 joules."})
    (card,) = store.add([draft])
    (listed,) = client.get("/cards", params={"status": "draft"}).json()
    assert listed["id"] == card.id and listed["check_numbers"] is True
    url = f"/cards/{card.id}"
    assert client.post(f"{url}/review", json={"rating": 3}).status_code == 409

    fixed = client.patch(url, json={"status": "approved", "answer": "A lot."}).json()
    assert (fixed["status"], fixed["answer"]) == ("approved", "A lot.")
    assert fixed["question"] == "Question 1?" and fixed["check_numbers"] is False
    assert [c["id"] for c in client.get("/cards/due").json()] == [card.id]
    reviewed = client.post(f"{url}/review", json={"rating": 4}).json()
    assert datetime.fromisoformat(reviewed["due"]) > datetime.now(UTC) + timedelta(days=1)
    assert client.get("/cards/due").json() == []

    assert client.delete(url).status_code == 204
    assert client.delete(url).status_code == 404
    assert client.patch(url, json={}).status_code == 404
    assert client.post(f"{url}/review", json={"rating": 3}).status_code == 404


def test_the_api_refuses_bad_input(client: TestClient, store: CardStore) -> None:
    (card,) = store.add([_draft()])
    url = f"/cards/{card.id}"
    for body in ({"status": "learned"}, {"question": " "}, {"answer": ""}):
        assert client.patch(url, json=body).status_code == 422
    for rating in (0, 5):
        assert client.post(f"{url}/review", json={"rating": rating}).status_code == 422
    assert client.get("/cards", params={"status": "x"}).status_code == 422
    assert client.delete(f"/cards/{2**63}").status_code == 422
