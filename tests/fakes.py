"""Test doubles shared by several test modules."""

from __future__ import annotations

import re
import time
from collections.abc import Generator, Mapping, Sequence
from typing import Any

from vectornote.generation import OllamaError
from vectornote.generation.rewrite import REWRITE_SYSTEM_PROMPT


class FakeLLM:
    """Records the conversations it receives and replies with a canned answer.

    `error` makes every call fail; `fail_after` lets streaming fail midway.
    """

    def __init__(self, reply: str = "A mutex gives mutual exclusion [1].") -> None:
        self.reply = reply
        self.error: Exception | None = None
        self.fail_after: int | None = None
        self.calls: list[list[dict[str, str]]] = []
        self.stream_closed = False
        self.delay = 0.0  # seconds between streamed pieces
        self.pieces_sent = 0
        self.used: list[str] = []
        self.installed = ["llama3.2:3b", "qwen2.5:7b"]
        self.json_replies: list[Any] = []  # one per call, the last one repeats
        self.models: list[str] = []  # models asked for with `with_model`
        # Follow-up rewriting is a separate kind of call, recorded apart from answers.
        self.rewrite_reply = ""
        self.rewrite_calls: list[list[dict[str, str]]] = []
        self.rewrite_max_tokens: list[int | None] = []

    def with_model(self, model: str) -> FakeLLM:
        self.models.append(model)
        return self

    def complete(
        self, messages: Sequence[Mapping[str, str]], max_tokens: int | None = None
    ) -> str:
        if messages[0]["content"] == REWRITE_SYSTEM_PROMPT:
            self.rewrite_calls.append([dict(m) for m in messages])
            self.rewrite_max_tokens.append(max_tokens)
            if self.error:
                raise self.error
            return self.rewrite_reply
        self.used.append("complete")
        self.calls.append([dict(m) for m in messages])
        if self.error:
            raise self.error
        return self.reply

    def list_models(self) -> list[str]:
        if self.error:
            raise self.error
        return self.installed

    def complete_json(
        self,
        messages: Sequence[Mapping[str, str]],
        schema: Mapping[str, Any],
        max_tokens: int | None = None,
    ) -> Any:
        self.used.append("json")
        self.calls.append([dict(m) for m in messages])
        if self.error:
            raise self.error
        return self.json_replies.pop(0) if len(self.json_replies) > 1 else self.json_replies[0]

    def stream(self, messages: Sequence[Mapping[str, str]]) -> Generator[str, None, None]:
        self.used.append("stream")
        self.calls.append([dict(m) for m in messages])
        self.stream_closed = False
        self.pieces_sent = 0
        if self.error:
            raise self.error
        try:
            for index, word in enumerate(re.findall(r"\S+\s*", self.reply)):
                if self.fail_after is not None and index >= self.fail_after:
                    raise OllamaError("Ollama stopped the reply: model crashed")
                time.sleep(self.delay)
                self.pieces_sent += 1
                yield word
        finally:
            self.stream_closed = True
