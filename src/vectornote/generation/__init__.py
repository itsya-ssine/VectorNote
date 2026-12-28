"""Answer generation with a local LLM."""

from vectornote.generation.ollama_client import (
    ChatModel,
    JsonModel,
    OllamaClient,
    OllamaError,
    OllamaModelNotFoundError,
    OllamaUnavailableError,
    SelectableChatModel,
)

__all__ = [
    "ChatModel",
    "JsonModel",
    "OllamaClient",
    "OllamaError",
    "OllamaModelNotFoundError",
    "OllamaUnavailableError",
    "SelectableChatModel",
]
