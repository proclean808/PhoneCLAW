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
# How the detected thing appears in the frame. A poster of a cable car or a
# mirror image of an extinguisher is a real observation, but not the object.
Presentation = Literal["physical", "depicted", "reflection", "unknown"]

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
    presentation: Presentation = "unknown"


class Evidence(BaseModel):
    id: str
    type: Literal["image", "video", "audio", "text"]
    captured_at: str
    uri: str
    detections: List[Detection] = Field(default_factory=list)
    # Labels each model that looked at this capture is able to report, e.g.
    # {"efficientdet-lite0": [<80 COCO labels>]}. Open-vocabulary models are
    # simply left out. Lets the reconciler say "this detector cannot see X".
    vocabularies: Dict[str, List[str]] = Field(default_factory=dict)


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
    presentation: Presentation = "unknown"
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
    presentation: Literal["direct", "depicted", "reflection"]  # physical/unknown -> direct
    matches_objective: bool                # a direct view of the target
    depicts_objective: bool = False        # target seen only as a picture or reflection
    confidence: float                      # max observation confidence
    supporting_observation_ids: List[str]
    supporting_evidence_ids: List[str]
    independent_captures: int              # distinct evidence ids
    agreeing_models: List[str]             # NOT independent verification
    state: Literal["open", "rejected_by_user", "confirmed_by_user"] = "open"
    correction_ids: List[str] = Field(default_factory=list)


class Contradiction(BaseModel):
    kind: Literal["competing_labels", "correction_conflicts_with_detection", "presentation_conflict"]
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
    undetectable_by: List[str]             # models whose vocabulary lacks the target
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


def _group(p: Presentation) -> str:
    return p if p in ("depicted", "reflection") else "direct"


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
                source_model=d.source_model, region=d.region, presentation=d.presentation))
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
    by_key: Dict[tuple, List[Observation]] = {}
    for o in observations:
        by_key.setdefault((o.label, _group(o.presentation)), []).append(o)
    hypotheses: List[Hypothesis] = []
    hyp_of_obs: Dict[str, Hypothesis] = {}
    for idx, ((label, group), obs) in enumerate(sorted(by_key.items()), start=1):
        ev_ids = sorted({o.evidence_id for o in obs})
        is_target = _matches(label, target)
        hypotheses.append(Hypothesis(
            id=f"hyp-{idx}", label=label, presentation=group,
            matches_objective=is_target and group == "direct",
            depicts_objective=is_target and group != "direct",
            confidence=max(o.confidence for o in obs),
            supporting_observation_ids=[o.id for o in obs],
            supporting_evidence_ids=ev_ids, independent_captures=len(ev_ids),
            agreeing_models=sorted({o.source_model for o in obs})))
        for o in obs:
            hyp_of_obs[o.id] = hypotheses[-1]

    # 6b. Reject / confirm corrections.
    contradictions: List[Contradiction] = []
    for applied in corrections:
        if applied.action not in ("reject", "confirm") or not applied.target_label:
            continue
        wanted = normalize_label(applied.target_label)
        for h in (h for h in hypotheses if h.label == wanted):
            h.state = "rejected_by_user" if applied.action == "reject" else "confirmed_by_user"
            h.correction_ids.append(applied.id)
            applied.applied_to.append(h.id)
            if applied.action != "reject" or h.confidence < CANDIDATE_MIN_CONFIDENCE:
                continue
            contradictions.append(Contradiction(
                kind="correction_conflicts_with_detection",
                detail=(f"User rejected '{h.label}' but detections reported it at "
                        f"confidence {h.confidence:.2f}; correction takes precedence."),
                evidence_ids=h.supporting_evidence_ids, hypothesis_ids=[h.id],
                correction_ids=[applied.id]))

    # 3. Competing labels, or a direct view vs. a picture/reflection, on the
    #    same region of the same capture.
    def live(o: Observation) -> bool:
        return hyp_of_obs[o.id].state != "rejected_by_user"

    for ev_id in sorted({o.evidence_id for o in observations}):
        ev_obs = [o for o in observations if o.evidence_id == ev_id and live(o)
                  and o.confidence >= CANDIDATE_MIN_CONFIDENCE]
        targets = [o for o in ev_obs if _matches(o.label, target)]
        rivals = [o for o in ev_obs if not _matches(o.label, target)]
        seen = set()
        for t in (t for t in targets if _group(t.presentation) == "direct"):
            th = hyp_of_obs[t.id]
            for r in rivals:
                rh = hyp_of_obs[r.id]
                if (th.id, rh.id) in seen or r.label in _GENERIC_LABELS \
                        or not _same_region(t.region, r.region):
                    continue
                seen.add((th.id, rh.id))
                contradictions.append(Contradiction(
                    kind="competing_labels",
                    detail=(f"{ev_id}: same region reported as '{t.label}' "
                            f"({t.confidence:.2f}) and '{r.label}' ({r.confidence:.2f})."),
                    evidence_ids=[ev_id], hypothesis_ids=[th.id, rh.id]))
            for r in (r for r in targets if _group(r.presentation) != "direct"):
                rh = hyp_of_obs[r.id]
                if (th.id, rh.id) in seen or not _same_region(t.region, r.region):
                    continue
                seen.add((th.id, rh.id))
                contradictions.append(Contradiction(
                    kind="presentation_conflict",
                    detail=(f"{ev_id}: '{t.label}' reported both as the object itself "
                            f"({t.source_model}) and as a {r.presentation} ({r.source_model})."),
                    evidence_ids=[ev_id], hypothesis_ids=[th.id, rh.id]))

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
    undetectable_by = sorted({m for ev in inp.evidence for m, vocab in ev.vocabularies.items()
                              if not any(_matches(v, target) for v in vocab)})
    likeness = [o for h in hypotheses if h.depicts_objective and h.state != "rejected_by_user"
                for o in (obs_by_id[i] for i in h.supporting_observation_ids)]
    likeness_obs = max(likeness, key=lambda o: o.confidence) if likeness else None

    next_capture = _next_capture(status, target, observations, target_obs,
                                 target_conflicts, hyp_of_obs, likeness_obs)
    spoken = _spoken(status, target, supporting, next_capture, likeness_obs,
                     undetectable_by if status == "needs_evidence" else [])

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
        undetectable_by=undetectable_by,
        context_notes=context_notes, corrections=corrections, status=status,
        next_capture=next_capture, spoken_response=spoken,
        authorized_action=authorized, pending_approval=pending)


# Coarse labels that describe the same object at a lower level of detail
# rather than a rival interpretation of it.
_GENERIC_LABELS = {"object", "wall mounted object", "cylinder", "red object", "unknown"}


def _describe(o: Observation) -> str:
    return o.description or o.label


def _lc(text: str) -> str:
    return text[0].lower() + text[1:]


def _next_capture(status: Status, target: str, observations: List[Observation],
                  target_obs: List[Observation], conflicts: List[Contradiction],
                  hyp_of_obs: Dict[str, Hypothesis],
                  likeness: Optional[Observation]) -> Optional[str]:
    if status == "identified":
        return None
    if status == "contradicted":
        c = conflicts[0]
        if c.kind == "presentation_conflict":
            return (f"Move to change the angle on the {target} in {c.evidence_ids[0]}; "
                    f"a real object keeps its shape, a picture or reflection shifts or flattens")
        return f"Closer, well-lit view of the object in {c.evidence_ids[0]} to resolve competing labels"
    if status == "candidate":
        best = max(target_obs, key=lambda o: o.confidence)
        return f"Second capture of the {_describe(best)} from a different angle"
    if likeness is not None:
        if likeness.presentation == "reflection":
            return (f"Turn away from the reflective surface in {likeness.evidence_id} "
                    f"toward where the reflected {target} would be")
        return f"Look beyond the picture in {likeness.evidence_id} for a real {target}"
    # needs_evidence: zoom in on the most promising thing already seen.
    pool = target_obs or [o for o in observations if hyp_of_obs[o.id].state != "rejected_by_user"]
    if pool:
        best = max(pool, key=lambda o: o.confidence)
        return f"Closer view of the {_describe(best)}"
    return f"Slow pan of nearby walls, exits and corridors to look for {_article(target)} {target}"


def _spoken(status: Status, target: str, supporting: List[str], next_capture: Optional[str],
            likeness: Optional[Observation], undetectable_by: List[str]) -> str:
    art = _article(target)
    if status == "identified":
        return f"{target.capitalize()} identified in {', '.join(supporting)}."
    if status == "candidate":
        return (f"Possible {target} in {', '.join(supporting)}, not yet confirmed. "
                f"Next: {_lc(next_capture)}.")
    if status == "contradicted":
        return (f"The evidence conflicts on whether this is {art} {target}. "
                f"Next: {_lc(next_capture)}.")
    msg = f"I have not identified {art} {target}."
    if likeness is not None:
        kind = "a reflection of" if likeness.presentation == "reflection" else "a picture of"
        msg += f" What I see appears to be {kind} one."
    if undetectable_by:
        msg += (f" The {', '.join(undetectable_by)} detector cannot recognise {art} {target}, "
                f"so a vision model needs to check.")
    if next_capture:
        msg += f" Next: {_lc(next_capture)}."
    return msg
