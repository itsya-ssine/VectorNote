"""Draft flashcards from passages, and drop the ones that cannot be trusted.

A small model invents things, and a wrong flashcard is learned by heart. So each card must quote
the sentence it is based on, the quote is looked up in the passage, and whatever is left is still
a draft that a person approves.
"""

from __future__ import annotations

import random
import re
import unicodedata
from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel

from vectornote.embeddings import Embedder
from vectornote.generation import JsonModel
from vectornote.models import Chunk
from vectornote.retrieval.bm25 import tokenize

CARDS_PER_PASSAGE = 2
MAX_TOKENS = 500
MIN_PASSAGE_CHARS = 200  # shorter ones are titles and captions
MIN_QUOTE_WORDS = 6  # less is a title or a label, not a statement
# Share of the answer's words that the quote must contain; the others were added by the model.
MIN_SUPPORT = 0.6
# Share of the answer's words that must not be in the question already.
MIN_NEW = 0.35
MAX_QUESTION_CHARS = 300
MAX_ANSWER_CHARS = 500
# Two questions closer than this ask the same thing.
DUPLICATE_SIMILARITY = 0.9

SYSTEM_PROMPT = (
    "You write flashcards that help a student remember their course. You get one passage from "
    f"the course notes and write at most {CARDS_PER_PASSAGE} cards about its most important "
    "facts: definitions, causes, differences, rules, how something works. One good card is better "
    "than two. Skip trivia such as version numbers, file paths, names of projects, web sites "
    "and anything about the course or its author.\n\n"
    "Rules:\n"
    "- quote: first copy the sentence of the passage that contains the fact, word for word.\n"
    "- question: ask what, why, how or when, never a yes or no question. "
    "It must make sense to someone who does not see the "
    "passage, so name the subject, and never mention the passage, the text, a figure or "
    "an example.\n"
    "- answer: one short sentence that answers the question, using only what the quote says.\n"
    "- Write in the language of the passage.\n"
    "- If the passage has no fact worth remembering (a table of contents, a list of links, "
    "exercises, only code), return no cards."
)

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "cards": {
            "type": "array",
            "maxItems": CARDS_PER_PASSAGE,
            "items": {
                "type": "object",
                # The quote comes first, so that the question is written about it.
                "properties": {
                    "quote": {"type": "string"},
                    "question": {"type": "string"},
                    "answer": {"type": "string"},
                },
                "required": ["quote", "question", "answer"],
            },
        }
    },
    "required": ["cards"],
}

Rejection = Literal[
    "incomplete",
    "quote not found",
    "answer not in the quote",
    "answer repeats the question",
    "yes or no question",
    "needs the passage",
    "duplicate",
]


class CardDraft(BaseModel):
    """A card nobody has checked yet."""

    question: str
    answer: str
    quote: str
    source: str
    page: int


@dataclass(frozen=True)
class Outcome:
    """What came out of one passage."""

    chunk: Chunk
    cards: list[CardDraft] = field(default_factory=list)
    rejected: list[tuple[CardDraft, Rejection]] = field(default_factory=list)


def spread(
    chunks: Sequence[Chunk], seed: int = 42, used: Collection[tuple[str, int]] = ()
) -> list[Chunk]:
    """The usable passages in an order that covers the documents early.

    Files take turns, and a page only comes back once every page of its file had a turn. The
    same seed gives the same order. The pages in `used`, which have cards already, come last.
    """
    rng = random.Random(seed)
    pages: dict[str, dict[int, list[Chunk]]] = {}
    for chunk in sorted(chunks, key=lambda c: c.chunk_id):
        if len(chunk.text) >= MIN_PASSAGE_CHARS:
            pages.setdefault(chunk.source, {}).setdefault(chunk.page, []).append(chunk)
    ranked: list[tuple[int, str, Chunk]] = []
    for source, by_page in pages.items():
        rounds: list[tuple[int, float, Chunk]] = []
        for group in by_page.values():
            rng.shuffle(group)
            rounds.extend((turn, rng.random(), chunk) for turn, chunk in enumerate(group))
        rounds.sort(key=lambda item: item[:2])
        ranked.extend((rank, source, chunk) for rank, (_, _, chunk) in enumerate(rounds))
    ordered = [chunk for _, _, chunk in sorted(ranked, key=lambda item: item[:2])]
    return sorted(ordered, key=lambda chunk: (chunk.source, chunk.page) in used)


def build_messages(passage: str) -> list[dict[str, str]]:
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": f"Passage:\n\n{passage}"},
    ]


def _fold(text: str) -> str:
    """Letters and digits only, without accents or case."""
    decomposed = unicodedata.normalize("NFKD", text).casefold()
    return "".join(char for char in decomposed if char.isalnum())


def _words(text: str) -> set[str]:
    """The words that carry meaning, cut to their first letters: "installing" is "install"."""
    return {word[:5] for word in tokenize(text)}


def _supported(answer: str, quote: str) -> bool:
    words = _words(answer)
    return not words or len(words & _words(quote)) >= MIN_SUPPORT * len(words)


def _repeats(answer: str, question: str) -> bool:
    words = _words(answer)
    return bool(words) and len(words - _words(question)) < MIN_NEW * len(words)


_YES_NO = re.compile(r"(?:yes|no|oui|non|true|false|vrai|faux)\b", re.IGNORECASE)
_NEEDS_PASSAGE = re.compile(
    r"\b(?:the|this|that) (?:passage|excerpt|quote|figure|(?:above|following|given) \w+"
    r"|text(?! (?:editor|file|string|box|field|mode|command)))\b"
    r"|\bthis (?:(?:text)?book|document|chapter|section|lecture|course|example|code)\b"
    r"|\b(?:above|below) (?:example|code|figure|table)\b"
    r"|\b(?:the course|the author|textbooks?|web ?site)\b"
    r"|\baccording to the (?:author|notes|course|document)\b"
    r"|\b(?:le|ce|du) (?:passage|texte|extrait)\b|\b(?:ci-dessus|ci-dessous)\b",
    re.IGNORECASE,
)


# Superscripts are flattened when text is read from a PDF: 10 to the power of 24 becomes "1024".
_FRAGILE = re.compile(
    r"\d\s*[x×*·]\s*10|\b10\s*[-−]\s*\d|\d{5}|\d(?:[,. ]\d{3}){2}"
    r"|[=^√∑∫±≤≥≈²³]|\b(?:squared|cubed|exponent|to the power)\b",
    re.IGNORECASE,
)


def has_fragile_numbers(card: CardDraft) -> bool:
    """True for formulas and large numbers, to compare with the original page.

    The checks cannot see a lost exponent, because the passage has lost it too.
    """
    return any(_FRAGILE.search(text) for text in (card.question, card.answer, card.quote))


def check(card: CardDraft, passage: str) -> Rejection | None:
    """Why the card cannot be used, or None if it passes the automatic checks."""
    question, answer, quote = _fold(card.question), _fold(card.answer), _fold(card.quote)
    if _YES_NO.match(card.answer):
        return "yes or no question"
    if not question or not answer or answer in question:
        return "incomplete"
    if len(card.question) > MAX_QUESTION_CHARS or len(card.answer) > MAX_ANSWER_CHARS:
        return "incomplete"
    if len(card.quote.split()) < MIN_QUOTE_WORDS or quote not in _fold(passage):
        return "quote not found"
    if not _supported(card.answer, card.quote):
        return "answer not in the quote"
    if _repeats(card.answer, card.question):
        return "answer repeats the question"
    if _NEEDS_PASSAGE.search(card.question):
        return "needs the passage"
    return None


def _parse(reply: object, chunk: Chunk) -> list[CardDraft]:
    """The cards in the model's reply; anything of another shape is ignored."""
    cards = reply.get("cards") if isinstance(reply, Mapping) else None
    drafts: list[CardDraft] = []
    for item in cards if isinstance(cards, list) else []:
        if not isinstance(item, Mapping):
            continue
        texts = {key: item.get(key) for key in ("question", "answer", "quote")}
        if all(isinstance(text, str) for text in texts.values()):
            cleaned = {key: " ".join(str(text).split()) for key, text in texts.items()}
            drafts.append(CardDraft(**cleaned, source=chunk.source, page=chunk.page))
    return drafts[:CARDS_PER_PASSAGE]


class CardGenerator:
    """Writes cards passage by passage and remembers the questions, to skip repeated ones."""

    def __init__(
        self, llm: JsonModel, embedder: Embedder, questions: Sequence[str] = ()
    ) -> None:
        """`questions` are those of cards that exist already."""
        self._llm = llm
        self._embedder = embedder
        self._seen = embedder.encode(list(questions)) if questions else []

    def _is_duplicate(self, question: str) -> bool:
        vector = self._embedder.encode([question])[0]
        for other in self._seen:  # the vectors have length 1
            if sum(a * b for a, b in zip(vector, other, strict=True)) >= DUPLICATE_SIMILARITY:
                return True
        self._seen.append(vector)
        return False

    def from_passage(self, chunk: Chunk) -> Outcome:
        reply = self._llm.complete_json(build_messages(chunk.text), SCHEMA, MAX_TOKENS)
        outcome = Outcome(chunk)
        for card in _parse(reply, chunk):
            reason = check(card, chunk.text)
            if reason is None and self._is_duplicate(card.question):
                reason = "duplicate"
            if reason is None:
                outcome.cards.append(card)
            else:
                outcome.rejected.append((card, reason))
        return outcome

    def generate(self, chunks: Sequence[Chunk], count: int) -> Iterator[Outcome]:
        """Go through the passages until there are `count` cards."""
        made = 0
        for chunk in chunks:
            if made >= count:
                return
            outcome = self.from_passage(chunk)
            made += len(outcome.cards)
            yield outcome
