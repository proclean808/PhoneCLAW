"""Production provider adapters (Phase 1B).

Only Anthropic is implemented. OpenAI, Gemini and OpenRouter remain registered
stubs until this path is proven end to end.
"""

from .errors import ProtocolError, ProviderRejected, ProviderTimeout, TransportError

__all__ = ["ProtocolError", "ProviderRejected", "ProviderTimeout", "TransportError"]
