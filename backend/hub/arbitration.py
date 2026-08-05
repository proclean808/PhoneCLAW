"""Deterministic arbitration (Phase 1A items 6 and 7).

Pure functions — no I/O, no clock, no randomness — so a run's outcome is
reproducible from its recorded branches alone.

The invariant that matters: **arbitration never invents an answer and never
substitutes one provider for another.** When branches disagree below the
threshold, or when providers fail, the run terminates in an explicit BLOCKED
state carrying the raw branches. A caller that wants a different answer must
issue a new command.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import List, Optional

from .contracts import ArbitrationPolicy, BlockedReason, ModelRef


@dataclass
class Branch:
    """One model's complete raw response. Preserved verbatim, always."""

    branch_id: str
    model: ModelRef
    text: str = ""
    ok: bool = True
    error: Optional[str] = None
    blocked_reason: Optional[BlockedReason] = None
    latency_ms: int = 0
    cost_usd: float = 0.0


@dataclass
class Arbitration:
    """The outcome of comparing branches. `branches` is never discarded."""

    resolved: bool
    branches: List[Branch]
    winner_branch_id: Optional[str] = None
    synthesized: Optional[str] = None
    blocked_reason: Optional[BlockedReason] = None
    detail: str = ""
    agreement: float = 0.0
    clusters: List[List[str]] = field(default_factory=list)

    @property
    def failed_branches(self) -> List[Branch]:
        return [b for b in self.branches if not b.ok]


_WS = re.compile(r"\s+")


def _normalize(text: str) -> str:
    return _WS.sub(" ", text.strip().lower())


def similarity(a: str, b: str) -> float:
    """Ratio in [0,1]. Deterministic; SequenceMatcher is not randomized."""
    na, nb = _normalize(a), _normalize(b)
    if not na and not nb:
        return 1.0
    if not na or not nb:
        return 0.0
    return SequenceMatcher(None, na, nb).ratio()


def cluster_branches(branches: List[Branch], threshold: float = 0.85) -> List[List[str]]:
    """Group agreeing branches. Single-link over the similarity graph.

    Deterministic: branches are processed in input order and each joins the
    first cluster whose representative it matches.
    """
    clusters: List[List[str]] = []
    reps: List[str] = []
    for b in branches:
        placed = False
        for i, rep in enumerate(reps):
            if similarity(rep, b.text) >= threshold:
                clusters[i].append(b.branch_id)
                placed = True
                break
        if not placed:
            clusters.append([b.branch_id])
            reps.append(b.text)
    return clusters


def arbitrate(
    branches: List[Branch],
    policy: ArbitrationPolicy = "none",
    quorum_threshold: float = 0.5,
    judge: Optional[ModelRef] = None,
    agreement_threshold: float = 0.85,
) -> Arbitration:
    """Decide a run's outcome from its branches.

    Ordering of checks is deliberate: a provider failure is reported as such
    even when the surviving branches would have agreed, because the operator
    asked for N opinions and got fewer.
    """
    ok = [b for b in branches if b.ok]
    failed = [b for b in branches if not b.ok]

    if not branches:
        return Arbitration(
            resolved=False,
            branches=[],
            blocked_reason="BLOCKED_INSUFFICIENT_QUORUM",
            detail="no branches were dispatched",
        )

    # Every branch failed — always a provider failure, never an empty success.
    if not ok:
        return Arbitration(
            resolved=False,
            branches=branches,
            blocked_reason="BLOCKED_PROVIDER_FAILURE",
            detail=_failure_detail(failed),
        )

    if policy == "none":
        # Single/parallel with no arbitration: succeed only if nothing failed.
        if failed:
            return Arbitration(
                resolved=False,
                branches=branches,
                blocked_reason="BLOCKED_PROVIDER_FAILURE",
                detail=_failure_detail(failed),
            )
        return Arbitration(
            resolved=True,
            branches=branches,
            winner_branch_id=ok[0].branch_id,
            synthesized=ok[0].text,
            agreement=1.0 if len(ok) == 1 else _agreement(ok, agreement_threshold),
            clusters=cluster_branches(ok, agreement_threshold),
            detail="no arbitration requested",
        )

    if policy == "quorum":
        # A quorum needs at least two opinions to mean anything.
        if len(ok) < 2:
            return Arbitration(
                resolved=False,
                branches=branches,
                blocked_reason="BLOCKED_INSUFFICIENT_QUORUM",
                detail=(
                    f"quorum requires at least 2 responding branches, got {len(ok)}"
                    + (f"; {_failure_detail(failed)}" if failed else "")
                ),
            )
        clusters = cluster_branches(ok, agreement_threshold)
        largest = max(clusters, key=len)
        agreement = len(largest) / len(ok)
        if agreement < quorum_threshold:
            return Arbitration(
                resolved=False,
                branches=branches,
                blocked_reason="BLOCKED_QUORUM_FAILURE",
                detail=(
                    f"largest agreeing cluster is {len(largest)}/{len(ok)} "
                    f"({agreement:.2f}), below threshold {quorum_threshold:.2f}"
                ),
                agreement=agreement,
                clusters=clusters,
            )
        winner = next(b for b in ok if b.branch_id == largest[0])
        return Arbitration(
            resolved=True,
            branches=branches,
            winner_branch_id=winner.branch_id,
            synthesized=winner.text,
            agreement=agreement,
            clusters=clusters,
            detail=f"quorum reached: {len(largest)}/{len(ok)} agreed",
        )

    if policy == "judge":
        if judge is None:
            return Arbitration(
                resolved=False,
                branches=branches,
                blocked_reason="BLOCKED_QUORUM_FAILURE",
                detail="judge policy selected but no judge model was named",
            )
        # The judge itself is a model call. Phase 1B shipped the Anthropic
        # adapter but not judge synthesis, so the run records that it reached
        # the judge stage rather than guessing a winner.
        return Arbitration(
            resolved=False,
            branches=branches,
            blocked_reason="BLOCKED_PROVIDER_FAILURE",
            detail=(
                f"judge {judge.key()} is not wired yet; "
                "raw branches preserved, no winner selected"
            ),
            clusters=cluster_branches(ok, agreement_threshold),
        )

    return Arbitration(
        resolved=False,
        branches=branches,
        blocked_reason="BLOCKED_QUORUM_FAILURE",
        detail=f"unknown arbitration policy {policy!r}",
    )


def _agreement(ok: List[Branch], threshold: float) -> float:
    clusters = cluster_branches(ok, threshold)
    return len(max(clusters, key=len)) / len(ok)


def _failure_detail(failed: List[Branch]) -> str:
    parts = [f"{b.model.key()}: {b.error or b.blocked_reason or 'failed'}" for b in failed]
    return "; ".join(parts)


__all__ = ["Arbitration", "Branch", "arbitrate", "cluster_branches", "similarity"]
