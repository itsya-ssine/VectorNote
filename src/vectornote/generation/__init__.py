"""Answer generation with a local LLM."""

from vectornote.generation.ollama_client import (
    ChatModel,
    OllamaClient,
    OllamaError,
    OllamaModelNotFoundError,
    OllamaUnavailableError,
    SelectableChatModel,
)

__all__ = [
    "ChatModel",
    "OllamaClient",
    "OllamaError",
    "OllamaModelNotFoundError",
    "OllamaUnavailableError",
    "SelectableChatModel",
]
