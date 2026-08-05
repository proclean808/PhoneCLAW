"""Usage and cost accounting (Phase 1B item 6).

Money is integer micros (1 USD = 1_000_000 micros) end to end. Floats are not
used for spend: a rounding drift in a ceiling check is a spend-control bug.

**Unpriced models fail closed.** There is no built-in price table and no
fallback estimate. A model with no configured price cannot be given a USD
ceiling, so `estimate()` raises and approval creation fails. Guessing a price
would mean authorizing a spend nobody actually specified.

Prices are supplied by the operator, either programmatically or via the
`PF1_MODEL_PRICES` env var:

    PF1_MODEL_PRICES='{"claude-x":{"input_per_mtok_micros":3000000,
                                   "output_per_mtok_micros":15000000}}'
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Dict, Optional

USD_MICROS = 1_000_000
_TOKENS_PER_MTOK = 1_000_000


class UnpricedModel(RuntimeError):
    """No price is configured for this model, so no ceiling can be enforced."""


class CostCeilingExceeded(RuntimeError):
    """Authorized spend or token ceiling reached. Generation must stop."""


@dataclass(frozen=True)
class ModelPrice:
    input_per_mtok_micros: int
    output_per_mtok_micros: int


@dataclass
class PriceBook:
    prices: Dict[str, ModelPrice] = field(default_factory=dict)

    @classmethod
    def from_env(cls, var: str = "PF1_MODEL_PRICES") -> "PriceBook":
        raw = os.environ.get(var, "").strip()
        if not raw:
            return cls()
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as e:
            raise UnpricedModel(f"{var} is not valid JSON: {e}") from e
        return cls({
            model: ModelPrice(
                input_per_mtok_micros=int(v["input_per_mtok_micros"]),
                output_per_mtok_micros=int(v["output_per_mtok_micros"]),
            )
            for model, v in parsed.items()
        })

    def price_for(self, model_id: str) -> ModelPrice:
        if model_id not in self.prices:
            raise UnpricedModel(
                f"no price configured for model {model_id!r} — set PF1_MODEL_PRICES "
                "or pass an explicit PriceBook; refusing to estimate a spend ceiling"
            )
        return self.prices[model_id]

    def cost_micros(self, model_id: str, tokens_in: int, tokens_out: int) -> int:
        p = self.price_for(model_id)
        # Integer arithmetic throughout; round half-up at the final division.
        numerator = (tokens_in * p.input_per_mtok_micros
                     + tokens_out * p.output_per_mtok_micros)
        return (numerator + _TOKENS_PER_MTOK // 2) // _TOKENS_PER_MTOK

    def estimate(self, model_id: str, max_input_tokens: int,
                 max_output_tokens: int) -> int:
        """Worst-case spend for a request. Raises UnpricedModel if unknown."""
        return self.cost_micros(model_id, max_input_tokens, max_output_tokens)


@dataclass
class UsageMeter:
    """Tracks one branch's live usage and enforces its ceilings.

    `charge()` is called as usage arrives from the provider. It raises
    CostCeilingExceeded the moment a ceiling is crossed so the caller can stop
    generation rather than discovering the overage afterwards.
    """

    model_id: str
    price_book: PriceBook
    max_output_tokens: Optional[int] = None
    max_cost_usd_micros: Optional[int] = None
    tokens_in: int = 0
    tokens_out: int = 0

    @property
    def cost_micros(self) -> int:
        return self.price_book.cost_micros(self.model_id, self.tokens_in, self.tokens_out)

    @property
    def cost_usd(self) -> float:
        """Display only. Never compare this against a ceiling."""
        return self.cost_micros / USD_MICROS

    def charge(self, tokens_in: int = 0, tokens_out: int = 0) -> None:
        self.tokens_in += max(0, tokens_in)
        self.tokens_out += max(0, tokens_out)
        self._enforce()

    def set_totals(self, tokens_in: Optional[int] = None,
                   tokens_out: Optional[int] = None) -> None:
        """Providers report cumulative totals; take them as authoritative."""
        if tokens_in is not None:
            self.tokens_in = max(0, tokens_in)
        if tokens_out is not None:
            self.tokens_out = max(0, tokens_out)
        self._enforce()

    def _enforce(self) -> None:
        if self.max_output_tokens is not None and self.tokens_out > self.max_output_tokens:
            raise CostCeilingExceeded(
                f"output tokens {self.tokens_out} exceeded authorized ceiling "
                f"{self.max_output_tokens}"
            )
        if self.max_cost_usd_micros is not None:
            spent = self.cost_micros
            if spent > self.max_cost_usd_micros:
                raise CostCeilingExceeded(
                    f"spend {spent} micros exceeded authorized ceiling "
                    f"{self.max_cost_usd_micros} micros"
                )


__all__ = [
    "CostCeilingExceeded",
    "ModelPrice",
    "PriceBook",
    "USD_MICROS",
    "UnpricedModel",
    "UsageMeter",
]
