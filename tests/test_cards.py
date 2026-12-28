"""Drafting flashcards: which passages are used, and which cards are dropped."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.fakes import FakeLLM
from vectornote.cards import CardDraft, CardGenerator, CardStore, has_fragile_numbers, spread
from vectornote.cards.generate import SCHEMA, check
from vectornote.cli import main
from vectornote.config import Settings
from vectornote.embeddings.hashing import HashingEmbedder
from vectornote.generation import OllamaClient, OllamaUnavailableError
from vectornote.models import Chunk
from vectornote.service import RagService

PASSAGE = (
    "A mutex guarantees that only one thread at a time can be inside the critical sec-\n"
    "tion. A semaphore is an integer counter with two atomic operations. "
    "Forgetting to unlock a mutex leaves every other thread waiting forever. "
) + "The kernel schedules threads. " * 3


def _chunk(source: str = "os.md", page: int = 1, index: int = 0, text: str = PASSAGE) -> Chunk:
    return Chunk(chunk_id=f"{source}#p{page}-c{index}", text=text, source=source, page=page)


def _card(**changes: str) -> dict[str, str]:
    return {
        "quote": "A mutex guarantees that only one thread at a time can be inside the "
        "critical section.",
        "question": "What does a mutex guarantee?",
        "answer": "That one thread at a time is in the critical section.",
    } | changes


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({}, None),
        (
            {"quote": "a semaphore is an INTEGER counter", "answer": "An integer counter."},
            None,
        ),
        ({"quote": "A mutex is a kind of spinlock."}, "quote not found"),
        ({"quote": "the critical section"}, "quote not found"),  # too short to be a statement
        ({"answer": "It assigns the value of another variable."}, "answer not in the quote"),
        ({"answer": "One thread in the critical sections at once."}, None),
        (
            {
                "question": "Why does a mutex guarantee only one thread at a time?",
                "answer": "A mutex guarantees only one thread at a time.",
            },
            "answer repeats the question",
        ),
        ({"answer": "Yes, it does."}, "yes or no question"),
        ({"question": "Where is the author's work?"}, "needs the passage"),
        ({"answer": " "}, "incomplete"),
        ({"question": "Is a semaphore a counter?", "answer": "A counter"}, "incomplete"),
        ({"answer": "word " * 200}, "incomplete"),
        ({"question": "What does the passage say about a mutex?"}, "needs the passage"),
        ({"question": "What does the code in the above example do?"}, "needs the passage"),
        ({"question": "Selon le texte, qu'est-ce qu'un mutex ?"}, "needs the passage"),
        ({"question": "How is this textbook written?"}, "needs the passage"),
        ({"question": "What does the text editor of an IDE do?"}, None),
    ],
)
def test_cards_are_checked(changes: dict[str, str], reason: str | None) -> None:
    assert check(CardDraft(**_card(**changes), source="os.md", page=1), PASSAGE) == reason


@pytest.mark.parametrize(
    ("answer", "fragile"),
    [
        ("It radiates 385x1024 joules per second.", True),
        ("About 6.02 × 1023 particles.", True),
        ("The energy is E = mc2.", True),
        ("Around 299,792,458 metres.", True),
        ("Python 3 was released in 2008.", False),
        ("A block has 1024 bytes.", False),
    ],
)
def test_formulas_and_large_numbers_are_pointed_out(answer: str, fragile: bool) -> None:
    card = CardDraft(**_card(answer=answer), source="a.pdf", page=1)
    assert has_fragile_numbers(card) is fragile


def test_a_question_is_only_asked_once() -> None:
    llm = FakeLLM()
    other = _card(
        quote="A semaphore is an integer counter",
        question="Define a semaphore.",
        answer="A counter",
    )
    llm.json_replies = [{"cards": [_card()]}, {"cards": [_card(), other]}]
    generator = CardGenerator(llm, HashingEmbedder(), ["Define a semaphore."])
    first, second = generator.generate([_chunk(), _chunk(page=2)], 5)
    assert [c.page for c in first.cards] == [1]
    assert [reason for _, reason in second.rejected] == ["duplicate", "duplicate"]


@pytest.mark.parametrize(
    "reply",
    [None, [], "text", {}, {"cards": None}, {"cards": ["x", {"question": "Q"}, {"quote": 1}]}],
)
def test_an_unusable_reply_makes_no_cards(reply: Any) -> None:
    llm = FakeLLM()
    llm.json_replies = [reply]
    outcome = CardGenerator(llm, HashingEmbedder()).from_passage(_chunk())
    assert outcome.cards == [] and outcome.rejected == []


def test_passages_cover_files_and_pages_early() -> None:
    chunks = [_chunk("a.pdf", page, i) for page in range(1, 11) for i in range(3)]
    chunks += [_chunk("b.pdf", page) for page in range(1, 4)]
    chunks.append(_chunk("title.md", text="Short title"))
    order = spread(chunks, seed=1)
    assert len(order) == 33 and order == spread(list(reversed(chunks)), seed=1)
    assert {c.source for c in order[:2]} == {"a.pdf", "b.pdf"}
    pages = [c.page for c in order if c.source == "a.pdf"]
    assert sorted(pages[:10]) == list(range(1, 11)) and pages[:10] != list(range(1, 11))
    assert order != spread(chunks, seed=2)
    last = spread(chunks, seed=1, used={("a.pdf", 1)})[-3:]
    assert {(c.source, c.page) for c in last} == {("a.pdf", 1)}


@pytest.mark.parametrize(
    ("content", "expected"), [('{"cards": []}', {"cards": []}), ('{"ca', None)]
)
def test_ollama_is_held_to_the_schema(content: str, expected: Any) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["format"] == SCHEMA and body["options"]["num_predict"] == 9
        return httpx.Response(200, json={"message": {"content": content}})

    client = OllamaClient("http://ollama", "m", transport=httpx.MockTransport(handler))
    assert client.complete_json([{"role": "user", "content": "x"}], SCHEMA, 9) == expected


# ---- command line --------------------------------------------------------


@pytest.fixture
def llm(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeLLM:
    data = tmp_path / "data"
    (data / "Systems").mkdir(parents=True)
    (data / "notes.md").write_text(PASSAGE)
    (data / "Systems" / "os.md").write_text(PASSAGE)
    monkeypatch.setenv("VECTORNOTE_DATA_DIR", str(data))
    monkeypatch.setenv("VECTORNOTE_CHROMA_DIR", str(tmp_path / "db"))
    monkeypatch.setenv("VECTORNOTE_EMBEDDING_MODEL", "hashing")
    monkeypatch.chdir(tmp_path)
    list(RagService(Settings()).ingest_directory(data))
    fake = FakeLLM()
    fake.json_replies = [{"cards": [_card(), _card(quote="Made up by the model.")]}]
    monkeypatch.setattr(RagService, "llm", property(lambda self: fake))
    return fake


def test_generate_saves_the_cards(llm: FakeLLM, capsys: pytest.CaptureFixture[str]) -> None:
    command = ["cards", "generate", "--course", "Systems", "--model", "big", "-n", "1"]
    assert main(command) == 0
    out = capsys.readouterr().out
    assert "1. What does a mutex guarantee?" in out and "(Systems/os.md, p. 1)" in out
    assert "1 card saved as drafts" in out and "quote not found" in out
    assert llm.models == ["big"]
    (card,) = CardStore(Path("cards")).list()
    assert (card.status, card.source) == ("draft", "Systems/os.md")

    assert main(command) == 1  # the only question there is has a card already
    assert "duplicate" in capsys.readouterr().out
    assert len(CardStore(Path("cards")).list()) == 1


def test_generate_can_write_a_file_instead(llm: FakeLLM) -> None:
    command = ["cards", "generate", "-n", "1", "-o", "cards.jsonl"]
    assert main(command) == 0
    (line,) = Path("cards.jsonl").read_text().splitlines()
    assert json.loads(line)["question"] == "What does a mutex guarantee?"
    assert CardStore(Path("cards")).list() == []
    assert main(command) == 2  # never overwrites by itself
    assert main([*command, "--force"]) == 0


def test_the_recommended_model_is_used_when_installed(
    llm: FakeLLM, capsys: pytest.CaptureFixture[str]
) -> None:
    command = ["cards", "generate", "-n", "1", "-o", "x.jsonl", "--force"]
    assert main(command) == 0
    assert "not installed" not in capsys.readouterr().out
    llm.installed = ["llama3.2:3b"]
    assert main(command) == 0
    assert "ollama pull qwen2.5:7b" in capsys.readouterr().out
    assert llm.models == ["qwen2.5:7b", "llama3.2:3b"]


def test_generate_keeps_what_was_made_before_a_failure(
    llm: FakeLLM, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["cards", "generate", "-n", "5"]) == 0  # the second file repeats the first
    assert "fewer than you asked for" in capsys.readouterr().out
    llm.error = OllamaUnavailableError("Ollama is down")
    assert main(["cards", "generate", "-o", "other.jsonl"]) == 2
    assert "Ollama is down" in capsys.readouterr().err
    assert main(["cards", "generate", "--course", "Physics", "-o", "x.jsonl"]) == 2
    assert main(["cards", "generate", "-n", "0", "-o", "x.jsonl"]) == 2
    assert not Path("x.jsonl").exists()
