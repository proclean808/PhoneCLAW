"""
PlatFormula.ONE — Context reconciliation (contract v0.1)

Deterministic reconciler for `platformula.context-reconciliation.v0.1`.
It never looks at pixels itself: perception adapters (on-device vision
models) attach `detections` to each evidence item, and this module turns
those detections, prior observations, user context and user corrections
into observations, hypotheses, contradictions and a status.

Rules enforced (and where):
1. Separate observations from inferences — `Observation` only restates what
   a detector reported about a specific evidence item; `Hypothesis` carries
   the interpretation and its support.
2. Context cannot substitute for missing visual evidence — context claims are
   returned as advisory `context_notes` and never create observations, raise
   confidence, or change status.
3. Preserve competing interpretations — every distinct label becomes a
   hypothesis; none are dropped, rejected ones are kept and marked.
4. Model agreement is not independent verification — independence is counted
   in distinct evidence captures, not in agreeing models on one capture.
5. Not detected != absent — no status or response ever asserts absence;
   evidence without a target detection is listed in `not_detected_in`.
6. Corrections retained with provenance — every correction is echoed with its
   source, timestamp and the ids it was applied to; relabeled observations
   keep their original label.
7. Device-changing actions require approval — `authorized_action` is only set
   for read-only actions or for device-changing actions with an approved
   approval id; otherwise the request is returned in `pending_approval`.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Dict, List, Literal, Optional, Set

from pydantic import BaseModel, Field

CONTRACT = "platformula.context-reconciliation.v0.1"

CANDIDATE_MIN_CONFIDENCE = 0.5
IDENTIFY_MIN_CONFIDENCE = 0.8
IDENTIFY_MIN_INDEPENDENT_CAPTURES = 2

Status = Literal["identified", "candidate", "needs_evidence", "contradicted"]

# ---------------------------------------------------------------------------
# Input models
# ---------------------------------------------------------------------------


class Detection(BaseModel):
    """What a perception model reported about one evidence item."""
    label: str                      # e.g. "fire_extinguisher", "wall_mounted_object"
    description: str = ""           # e.g. "red cylinder mounted on wall near door"
    confidence: float = Field(ge=0.0, le=1.0)
    source_model: str               # e.g. "yolo-v11n-ondevice"
    region: Optional[List[float]] = None  # [x, y, w, h], normalized


class Evidence(BaseModel):
    id: str
    type: Literal["image", "video", "audio", "text"]
    captured_at: str
    uri: str
    detections: List[Detection] = Field(default_factory=list)


class ContextClaim(BaseModel):
    claim: str
    source: str
    expires_at: Optional[str] = None


class Observation(BaseModel):
    id: str
    evidence_id: str
    label: str
    description: str = ""
    confidence: float
    source_model: str
    region: Optional[List[float]] = None
    origin: Literal["evidence", "prior"] = "evidence"
    relabeled_from: Optional[str] = None
    relabeled_by: Optional[str] = None  # correction id


class UserCorrection(BaseModel):
    id: str
    action: Literal["reject", "confirm", "relabel"]
    target_label: Optional[str] = None       # hypothesis label to reject/confirm
    observation_id: Optional[str] = None     # observation to relabel
    new_label: Optional[str] = None
    note: str = ""
    source: str = "user"
    made_at: Optional[str] = None


class RequestedAction(BaseModel):
    capability_id: str
    args: Dict = Field(default_factory=dict)
    device_changing: bool = True   # default to the safe assumption
    approval_id: Optional[str] = None


class ReconciliationInput(BaseModel):
    objective: str
    evidence: List[Evidence] = Field(default_factory=list)
    context: List[ContextClaim] = Field(default_factory=list)
    prior_observations: List[Observation] = Field(default_factory=list)
    user_corrections: List[UserCorrection] = Field(default_factory=list)
    requested_action: Optional[RequestedAction] = None

# ---------------------------------------------------------------------------
# Output models
# ---------------------------------------------------------------------------


class Hypothesis(BaseModel):
    id: str
    label: str
    matches_objective: bool
    confidence: float                      # max observation confidence
    supporting_observation_ids: List[str]
    supporting_evidence_ids: List[str]
    independent_captures: int              # distinct evidence ids
    agreeing_models: List[str]             # NOT independent verification
    state: Literal["open", "rejected_by_user", "confirmed_by_user"] = "open"
    correction_ids: List[str] = Field(default_factory=list)


class Contradiction(BaseModel):
    kind: Literal["competing_labels", "correction_conflicts_with_detection"]
    detail: str
    evidence_ids: List[str] = Field(default_factory=list)
    hypothesis_ids: List[str] = Field(default_factory=list)
    correction_ids: List[str] = Field(default_factory=list)


class ContextNote(BaseModel):
    claim: str
    source: str
    expires_at: Optional[str]
    state: Literal["active", "expired", "expiry_unverifiable"]
    note: str = "advisory only; not visual evidence"


class AppliedCorrection(UserCorrection):
    applied_to: List[str] = Field(default_factory=list)


class ReconciliationOutput(BaseModel):
    contract: str = CONTRACT
    target: str
    observations: List[Observation]
    hypotheses: List[Hypothesis]
    supporting_evidence_ids: List[str]
    contradictions: List[Contradiction]
    not_detected_in: List[str]
    context_notes: List[ContextNote]
    corrections: List[AppliedCorrection]
    status: Status
    next_capture: Optional[str]
    spoken_response: str
    authorized_action: Optional[RequestedAction] = None
    pending_approval: Optional[RequestedAction] = None

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


_OBJECTIVE_PREFIX = re.compile(
    r"^\s*(?:please\s+)?(?:find|locate|look\s+for|search\s+for|identify|spot)\s+"
    r"(?:a|an|the|any|some)?\s*", re.I)


def normalize_label(label: str) -> str:
    return re.sub(r"[\s_\-]+", " ", label.strip().lower())


def objective_target(objective: str) -> str:
    return normalize_label(_OBJECTIVE_PREFIX.sub("", objective).rstrip(" .!?"))


def _matches(label: str, target: str) -> bool:
    lab = normalize_label(label)
    if lab == target:
        return True
    # "extinguisher" vs "fire extinguisher": accept when one is a whole-word
    # suffix of the other (head noun match), not arbitrary substrings.
    return lab.endswith(" " + target) or target.endswith(" " + lab)


def _article(phrase: str) -> str:
    return "an" if phrase[:1].lower() in "aeiou" else "a"


def _parse_ts(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        ts = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


def _same_region(a: Optional[List[float]], b: Optional[List[float]]) -> bool:
    if a is None or b is None:
        return True  # unlocalized detections on one frame may refer to the same thing
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    iy = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    inter = ix * iy
    union = aw * ah + bw * bh - inter
    return union > 0 and inter / union >= 0.5

# ---------------------------------------------------------------------------
# Reconciler
# ---------------------------------------------------------------------------


def reconcile(inp: ReconciliationInput, *, now: Optional[datetime] = None,
              approved_approval_ids: Optional[Set[str]] = None) -> ReconciliationOutput:
    now = now or datetime.now(timezone.utc)
    approved_approval_ids = approved_approval_ids or set()
    target = objective_target(inp.objective)

    # 1. Observations: only what detectors reported on concrete evidence.
    observations: List[Observation] = [o.model_copy() for o in inp.prior_observations]
    for o in observations:
        o.origin = "prior"
    for ev in inp.evidence:
        for i, d in enumerate(ev.detections):
            observations.append(Observation(
                id=f"{ev.id}:obs-{i + 1}", evidence_id=ev.id, label=normalize_label(d.label),
                description=d.description, confidence=d.confidence,
                source_model=d.source_model, region=d.region))
    obs_by_id = {o.id: o for o in observations}

    # 6a. Relabel corrections mutate labels but keep the original with provenance.
    corrections: List[AppliedCorrection] = []
    for c in inp.user_corrections:
        applied = AppliedCorrection(**c.model_dump())
        if c.action == "relabel" and c.observation_id in obs_by_id and c.new_label:
            o = obs_by_id[c.observation_id]
            o.relabeled_from, o.relabeled_by = o.label, c.id
            o.label = normalize_label(c.new_label)
            applied.applied_to.append(o.id)
        corrections.append(applied)

    # 3/4. One hypothesis per distinct label; independence counted by capture.
    by_label: Dict[str, List[Observation]] = {}
    for o in observations:
        by_label.setdefault(o.label, []).append(o)
    hypotheses: List[Hypothesis] = []
    for idx, (label, obs) in enumerate(sorted(by_label.items()), start=1):
        ev_ids = sorted({o.evidence_id for o in obs})
        hypotheses.append(Hypothesis(
            id=f"hyp-{idx}", label=label, matches_objective=_matches(label, target),
            confidence=max(o.confidence for o in obs),
            supporting_observation_ids=[o.id for o in obs],
            supporting_evidence_ids=ev_ids, independent_captures=len(ev_ids),
            agreeing_models=sorted({o.source_model for o in obs})))
    hyp_by_label = {h.label: h for h in hypotheses}

    # 6b. Reject / confirm corrections.
    contradictions: List[Contradiction] = []
    for applied in corrections:
        if applied.action not in ("reject", "confirm") or not applied.target_label:
            continue
        h = hyp_by_label.get(normalize_label(applied.target_label))
        if h is None:
            continue
        h.state = "rejected_by_user" if applied.action == "reject" else "confirmed_by_user"
        h.correction_ids.append(applied.id)
        applied.applied_to.append(h.id)
        if applied.action == "reject" and h.confidence >= CANDIDATE_MIN_CONFIDENCE:
            contradictions.append(Contradiction(
                kind="correction_conflicts_with_detection",
                detail=(f"User rejected '{h.label}' but detections reported it at "
                        f"confidence {h.confidence:.2f}; correction takes precedence."),
                evidence_ids=h.supporting_evidence_ids, hypothesis_ids=[h.id],
                correction_ids=[applied.id]))

    # 3. Competing labels on the same region of the same capture.
    for ev_id in sorted({o.evidence_id for o in observations}):
        ev_obs = [o for o in observations
                  if o.evidence_id == ev_id and o.confidence >= CANDIDATE_MIN_CONFIDENCE]
        targets = [o for o in ev_obs if _matches(o.label, target)]
        rivals = [o for o in ev_obs if not _matches(o.label, target)
                  and hyp_by_label[o.label].state != "rejected_by_user"]
        for t in targets:
            if hyp_by_label[t.label].state == "rejected_by_user":
                continue
            for r in rivals:
                if _same_region(t.region, r.region) and r.label not in _GENERIC_LABELS:
                    contradictions.append(Contradiction(
                        kind="competing_labels",
                        detail=(f"{ev_id}: same region reported as '{t.label}' "
                                f"({t.confidence:.2f}) and '{r.label}' ({r.confidence:.2f})."),
                        evidence_ids=[ev_id],
                        hypothesis_ids=[hyp_by_label[t.label].id, hyp_by_label[r.label].id]))

    # 2. Context is advisory only.
    context_notes: List[ContextNote] = []
    for c in inp.context:
        exp = _parse_ts(c.expires_at)
        if c.expires_at and exp is None:
            state = "expiry_unverifiable"
        elif exp is not None and exp <= now:
            state = "expired"
        else:
            state = "active"
        context_notes.append(ContextNote(claim=c.claim, source=c.source,
                                         expires_at=c.expires_at, state=state))

    # Status.
    live_targets = [h for h in hypotheses
                    if h.matches_objective and h.state != "rejected_by_user"]
    supporting = sorted({e for h in live_targets for e in h.supporting_evidence_ids})
    target_obs = [o for h in live_targets for o in (obs_by_id[i] for i in h.supporting_observation_ids)]
    strong_captures = {o.evidence_id for o in target_obs if o.confidence >= IDENTIFY_MIN_CONFIDENCE}
    target_hyp_ids = {h.id for h in live_targets}
    target_conflicts = [c for c in contradictions if target_hyp_ids & set(c.hypothesis_ids)]

    if not live_targets:
        status: Status = "needs_evidence"
    elif target_conflicts:
        status = "contradicted"
    elif any(h.state == "confirmed_by_user" for h in live_targets) or \
            len(strong_captures) >= IDENTIFY_MIN_INDEPENDENT_CAPTURES:
        status = "identified"
    elif any(o.confidence >= CANDIDATE_MIN_CONFIDENCE for o in target_obs):
        status = "candidate"
    else:
        status = "needs_evidence"

    detected_in = {o.evidence_id for o in target_obs}
    not_detected_in = [ev.id for ev in inp.evidence if ev.id not in detected_in]

    next_capture = _next_capture(status, target, observations, target_obs,
                                 target_conflicts, hyp_by_label)
    spoken = _spoken(status, target, supporting, next_capture)

    # 7. Approval gate.
    authorized = pending = None
    if inp.requested_action is not None:
        a = inp.requested_action
        if not a.device_changing or (a.approval_id and a.approval_id in approved_approval_ids):
            authorized = a
        else:
            pending = a

    return ReconciliationOutput(
        target=target, observations=observations, hypotheses=hypotheses,
        supporting_evidence_ids=supporting if status != "needs_evidence" else [],
        contradictions=contradictions, not_detected_in=not_detected_in,
        context_notes=context_notes, corrections=corrections, status=status,
        next_capture=next_capture, spoken_response=spoken,
        authorized_action=authorized, pending_approval=pending)


# Coarse labels that describe the same object at a lower level of detail
# rather than a rival interpretation of it.
_GENERIC_LABELS = {"object", "wall mounted object", "cylinder", "red object", "unknown"}


def _describe(o: Observation) -> str:
    return o.description or o.label


def _next_capture(status: Status, target: str, observations: List[Observation],
                  target_obs: List[Observation], conflicts: List[Contradiction],
                  hyp_by_label: Dict[str, Hypothesis]) -> Optional[str]:
    if status == "identified":
        return None
    if status == "contradicted":
        return f"Closer, well-lit view of the object in {conflicts[0].evidence_ids[0]} to resolve competing labels"
    if status == "candidate":
        best = max(target_obs, key=lambda o: o.confidence)
        return f"Second capture of the {_describe(best)} from a different angle"
    # needs_evidence: zoom in on the most promising thing already seen.
    pool = target_obs or [o for o in observations
                          if hyp_by_label[o.label].state != "rejected_by_user"]
    if pool:
        best = max(pool, key=lambda o: o.confidence)
        return f"Closer view of the {_describe(best)}"
    return f"Slow pan of nearby walls, exits and corridors to look for {_article(target)} {target}"


def _spoken(status: Status, target: str, supporting: List[str],
            next_capture: Optional[str]) -> str:
    art = _article(target)
    if status == "identified":
        return f"{target.capitalize()} identified in {', '.join(supporting)}."
    if status == "candidate":
        return (f"Possible {target} in {', '.join(supporting)}, not yet confirmed. "
                f"Next: {next_capture[0].lower() + next_capture[1:]}.")
    if status == "contradicted":
        return (f"The evidence conflicts on whether this is {art} {target}. "
                f"Next: {next_capture[0].lower() + next_capture[1:]}.")
    msg = f"I have not identified {art} {target}."
    if next_capture:
        msg += f" Next: {next_capture[0].lower() + next_capture[1:]}."
    return msg
