"""Client for the Ollama HTTP API."""

from __future__ import annotations

import json
import re
from collections.abc import Generator, Mapping, Sequence
from typing import Any, Protocol

import httpx

from vectornote.generation.streaming import ThinkFilter

_THINK_BLOCK = re.compile(r"<think>.*?</think>", re.DOTALL)


class OllamaError(RuntimeError):
    """Something went wrong while talking to Ollama."""


class OllamaUnavailableError(OllamaError):
    """Ollama is not reachable or did not answer in time."""


class OllamaModelNotFoundError(OllamaError):
    """The configured model is not installed in Ollama."""


class ChatModel(Protocol):
    """Anything that can complete a chat conversation."""

    def complete(
        self, messages: Sequence[Mapping[str, str]], max_tokens: int | None = None
    ) -> str: ...

    def stream(self, messages: Sequence[Mapping[str, str]]) -> Generator[str, None, None]: ...


class JsonModel(Protocol):
    """A model that can be held to a JSON schema."""

    def complete_json(
        self,
        messages: Sequence[Mapping[str, str]],
        schema: Mapping[str, Any],
        max_tokens: int | None = None,
    ) -> Any:
        """The parsed reply, or None when it is not valid JSON (for example cut off)."""
        ...


class SelectableChatModel(ChatModel, JsonModel, Protocol):
    """A `ChatModel` that can answer a single question with another model."""

    def with_model(self, model: str) -> SelectableChatModel:
        """The same connection, answering with another model."""
        ...

    def list_models(self) -> list[str]:
        """Names of the installed models."""
        ...


def _can_chat(entry: Mapping[str, Any]) -> bool:
    """Leaves out cloud models, which would send the documents away, and embedding models."""
    if entry.get("remote_host") or entry.get("remote_model"):
        return False
    if re.search(r"[:-]cloud$", str(entry.get("name", ""))):
        return False
    capabilities = entry.get("capabilities")
    if capabilities:
        return "completion" in capabilities
    family = str((entry.get("details") or {}).get("family", ""))
    return "bert" not in family


class OllamaClient:
    def __init__(
        self,
        base_url: str,
        model: str,
        timeout: float = 300.0,
        temperature: float = 0.1,
        num_ctx: int = 4096,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout = timeout
        self.temperature = temperature
        self.num_ctx = num_ctx
        self._transport = transport

    def with_model(self, model: str) -> OllamaClient:
        return OllamaClient(
            self.base_url,
            model,
            timeout=self.timeout,
            temperature=self.temperature,
            num_ctx=self.num_ctx,
            transport=self._transport,
        )

    def list_models(self, timeout: float = 3.0) -> list[str]:
        """Names of the installed models that run on this machine and can answer questions."""
        try:
            with httpx.Client(timeout=timeout, transport=self._transport) as client:
                response = client.get(f"{self.base_url}/api/tags")
        except httpx.TransportError as exc:
            raise OllamaUnavailableError(
                f"Cannot reach Ollama at {self.base_url}. "
                "Is it running? Start it with `ollama serve`."
            ) from exc
        if response.is_error:
            raise OllamaError(f"Ollama returned HTTP {response.status_code}")
        try:
            entries = response.json().get("models") or []
        except ValueError as exc:
            raise OllamaError("Ollama sent an unreadable list of models") from exc
        return sorted(str(entry["name"]) for entry in entries if _can_chat(entry))

    def _payload(
        self,
        messages: Sequence[Mapping[str, str]],
        stream: bool,
        max_tokens: int | None = None,
    ) -> dict[str, Any]:
        options: dict[str, Any] = {"temperature": self.temperature, "num_ctx": self.num_ctx}
        if max_tokens is not None:
            options["num_predict"] = max_tokens
        return {
            "model": self.model,
            "messages": [dict(message) for message in messages],
            "stream": stream,
            "options": options,
        }

    def _unavailable(self, exc: httpx.HTTPError) -> OllamaUnavailableError:
        if isinstance(exc, httpx.TimeoutException):
            return OllamaUnavailableError(
                f"Ollama did not answer within {self.timeout:.0f}s. "
                "The model may still be loading, or it is too large for this machine."
            )
        if not isinstance(exc, httpx.ConnectError):
            return OllamaUnavailableError(
                "The connection to Ollama was lost before the answer was complete. "
                "It may have run out of memory or been restarted; try again."
            )
        return OllamaUnavailableError(
            f"Cannot reach Ollama at {self.base_url}. Is it running? Start it with `ollama serve`."
        )

    def complete(
        self, messages: Sequence[Mapping[str, str]], max_tokens: int | None = None
    ) -> str:
        """Send a conversation and return the full reply (reasoning blocks removed).

        `max_tokens` caps the length of the reply (used for short utility calls).
        """
        return self._send(self._payload(messages, stream=False, max_tokens=max_tokens))

    def complete_json(
        self,
        messages: Sequence[Mapping[str, str]],
        schema: Mapping[str, Any],
        max_tokens: int | None = None,
    ) -> Any:
        payload = self._payload(messages, stream=False, max_tokens=max_tokens)
        reply = self._send(payload | {"format": dict(schema)})
        try:
            return json.loads(reply)
        except ValueError:
            return None

    def _send(self, payload: Mapping[str, Any]) -> str:
        try:
            with httpx.Client(timeout=self.timeout, transport=self._transport) as client:
                response = client.post(f"{self.base_url}/api/chat", json=payload)
        except httpx.TransportError as exc:
            raise self._unavailable(exc) from exc
        if response.status_code == 404:
            raise OllamaModelNotFoundError(
                f"Model '{self.model}' is not installed. Run: ollama pull {self.model}"
            )
        if response.is_error:
            raise OllamaError(f"Ollama returned HTTP {response.status_code}: {response.text[:200]}")
        content = str(response.json()["message"]["content"])
        return _THINK_BLOCK.sub("", content).strip()

    def stream(self, messages: Sequence[Mapping[str, str]]) -> Generator[str, None, None]:
        """Yield the reply piece by piece as the model produces it.

        Reasoning blocks are removed. Nothing is sent until the first piece is requested,
        and closing the iterator early closes the connection, which stops the generation.
        """
        payload = self._payload(messages, stream=True)
        visible = ThinkFilter()
        try:
            with httpx.Client(timeout=self.timeout, transport=self._transport) as client:
                with client.stream("POST", f"{self.base_url}/api/chat", json=payload) as response:
                    if response.status_code == 404:
                        raise OllamaModelNotFoundError(
                            f"Model '{self.model}' is not installed. Run: ollama pull {self.model}"
                        )
                    if response.is_error:
                        body = response.read().decode("utf-8", errors="replace")
                        raise OllamaError(
                            f"Ollama returned HTTP {response.status_code}: {body[:200]}"
                        )
                    for line in response.iter_lines():
                        if not line.strip():
                            continue
                        data = json.loads(line)
                        if "error" in data:
                            raise OllamaError(f"Ollama stopped the reply: {data['error']}")
                        piece = visible.feed(str(data.get("message", {}).get("content", "")))
                        if piece:
                            yield piece
                        if data.get("done"):
                            break
        except httpx.TransportError as exc:
            raise self._unavailable(exc) from exc
        rest = visible.finish()
        if rest:
            yield rest

    def chat(self, prompt: str) -> str:
        """Send a single user message (used by the smoke script)."""
        return self.complete([{"role": "user", "content": prompt}])
