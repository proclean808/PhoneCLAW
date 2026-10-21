"""Unit tests for the context-reconciliation contract (no network, no Mongo)."""
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from reconciliation import ReconciliationInput, objective_target, reconcile  # noqa: E402

NOW = datetime(2026, 10, 21, 12, 0, tzinfo=timezone.utc)


def frame(fid, *detections, at="2026-10-21T11:59:00Z"):
    return {"id": fid, "type": "image", "captured_at": at,
            "uri": f"local://{fid}.jpg", "detections": list(detections)}


def det(label, conf, model="yolo-ondevice", desc="", region=None, presentation="unknown"):
    return {"label": label, "confidence": conf, "source_model": model,
            "description": desc, "region": region, "presentation": presentation}


def run(**kw):
    payload = {"objective": "Find a fire extinguisher", **kw}
    approved = kw.pop("approved", None)
    payload.pop("approved", None)
    return reconcile(ReconciliationInput(**payload), now=NOW, approved_approval_ids=approved)


HOSTEL = {"claim": "User is inside a San Francisco hostel", "source": "user",
          "expires_at": "2026-10-21T18:00:00Z"}


def test_objective_target():
    assert objective_target("Find a fire extinguisher") == "fire extinguisher"
    assert objective_target("please locate the exit sign.") == "exit sign"


def test_contract_example_needs_evidence():
    out = run(evidence=[frame("frame-001", det("wall_mounted_object", 0.62,
                                               desc="wall-mounted object"))],
              context=[HOSTEL])
    assert out.status == "needs_evidence"
    assert out.supporting_evidence_ids == []
    assert out.next_capture == "Closer view of the wall-mounted object"
    assert out.spoken_response.startswith("I have not identified a fire extinguisher.")
    assert out.authorized_action is None
    assert out.not_detected_in == ["frame-001"]


def test_context_cannot_substitute_for_evidence():
    out = run(evidence=[frame("frame-001")],
              context=[{"claim": "Hostels must have a fire extinguisher on every floor",
                        "source": "user"}, HOSTEL])
    assert out.status == "needs_evidence"
    assert out.observations == [] and out.hypotheses == []
    assert all(n.note.startswith("advisory") for n in out.context_notes)


def test_context_expiry_states():
    out = run(context=[{"claim": "a", "source": "user", "expires_at": "2026-10-21T00:00:00Z"},
                       {"claim": "b", "source": "user", "expires_at": "<timestamp>"},
                       HOSTEL])
    assert [n.state for n in out.context_notes] == ["expired", "expiry_unverifiable", "active"]


def test_not_detected_never_means_absent():
    out = run(evidence=[frame("frame-001"), frame("frame-002")])
    assert out.status == "needs_evidence"
    assert out.not_detected_in == ["frame-001", "frame-002"]
    text = out.spoken_response.lower()
    assert "no fire extinguisher" not in text and "there is no" not in text
    assert "absent" not in text


def test_single_capture_is_candidate_even_with_many_agreeing_models():
    out = run(evidence=[frame("frame-001",
                              det("fire_extinguisher", 0.95, model="yolo"),
                              det("fire extinguisher", 0.93, model="clip"),
                              det("fire-extinguisher", 0.91, model="llava"))])
    h = next(h for h in out.hypotheses if h.matches_objective)
    assert h.independent_captures == 1
    assert h.agreeing_models == ["clip", "llava", "yolo"]
    assert out.status == "candidate"
    assert out.supporting_evidence_ids == ["frame-001"]
    assert "different angle" in out.next_capture


def test_two_independent_captures_identify():
    out = run(evidence=[frame("frame-001", det("fire_extinguisher", 0.9)),
                        frame("frame-002", det("fire_extinguisher", 0.88))])
    assert out.status == "identified"
    assert out.supporting_evidence_ids == ["frame-001", "frame-002"]
    assert out.next_capture is None
    assert out.spoken_response == "Fire extinguisher identified in frame-001, frame-002."


def test_competing_interpretations_preserved_and_flagged():
    region = [0.4, 0.3, 0.1, 0.2]
    out = run(evidence=[frame("frame-001",
                              det("fire_extinguisher", 0.7, region=region),
                              det("red_trash_can", 0.65, region=region))])
    labels = {h.label for h in out.hypotheses}
    assert labels == {"fire extinguisher", "red trash can"}
    assert out.status == "contradicted"
    assert out.contradictions[0].kind == "competing_labels"


def test_separate_regions_do_not_conflict():
    out = run(evidence=[frame("frame-001",
                              det("fire_extinguisher", 0.7, region=[0.1, 0.1, 0.1, 0.2]),
                              det("red_trash_can", 0.65, region=[0.7, 0.6, 0.1, 0.2]))])
    assert out.status == "candidate"
    assert out.contradictions == []


def test_user_rejection_retained_with_provenance():
    out = run(evidence=[frame("frame-001", det("fire_extinguisher", 0.85))],
              user_corrections=[{"id": "corr-1", "action": "reject",
                                 "target_label": "fire extinguisher",
                                 "note": "that's a red water bottle",
                                 "made_at": "2026-10-21T11:59:30Z"}])
    h = out.hypotheses[0]
    assert h.state == "rejected_by_user" and h.correction_ids == ["corr-1"]
    assert out.status == "needs_evidence"
    c = out.corrections[0]
    assert c.source == "user" and c.made_at and c.applied_to == [h.id]
    assert out.contradictions[0].kind == "correction_conflicts_with_detection"


def test_relabel_keeps_original_label():
    out = run(evidence=[frame("frame-001", det("red_cylinder", 0.6))],
              user_corrections=[{"id": "corr-2", "action": "relabel",
                                 "observation_id": "frame-001:obs-1",
                                 "new_label": "fire extinguisher"}])
    o = out.observations[0]
    assert o.label == "fire extinguisher"
    assert o.relabeled_from == "red cylinder" and o.relabeled_by == "corr-2"
    assert out.status == "candidate"


def test_user_confirmation_still_needs_evidence():
    confirm = [{"id": "corr-3", "action": "confirm", "target_label": "fire extinguisher"}]
    assert run(user_corrections=confirm).status == "needs_evidence"
    out = run(evidence=[frame("frame-001", det("fire_extinguisher", 0.55))],
              user_corrections=confirm)
    assert out.status == "identified"


def test_prior_observations_count_as_independent_capture():
    prior = [{"id": "frame-000:obs-1", "evidence_id": "frame-000",
              "label": "fire extinguisher", "confidence": 0.9, "source_model": "yolo"}]
    out = run(evidence=[frame("frame-001", det("fire_extinguisher", 0.9))],
              prior_observations=prior)
    assert out.status == "identified"
    assert out.observations[0].origin == "prior"


def test_device_changing_action_requires_approval():
    action = {"capability_id": "fs.write", "args": {"path": "~/note.txt"},
              "device_changing": True, "approval_id": "appr-1"}
    out = run(requested_action=action)
    assert out.authorized_action is None and out.pending_approval.capability_id == "fs.write"
    out = run(requested_action=action, approved={"appr-1"})
    assert out.authorized_action.capability_id == "fs.write" and out.pending_approval is None


def test_read_only_action_authorized_without_approval():
    out = run(requested_action={"capability_id": "fs.list", "args": {"path": "~"},
                                "device_changing": False})
    assert out.authorized_action is not None


# ---------- field cases: extinguisher, curtain, cable car poster, reflection ----------
# Labels efficientdet-lite0 (Sight Buddy's on-device detector) can emit; COCO
# has no fire extinguisher, curtain, poster or cable car.
COCO_SAMPLE = ["person", "chair", "couch", "potted plant", "tv", "fire hydrant", "train", "bus"]
GEMMA = "gemma-4-e2b"


def coco_frame(fid, *detections):
    f = frame(fid, *detections)
    f["vocabularies"] = {"efficientdet-lite0": COCO_SAMPLE}
    return f


def test_field_extinguisher_outside_detector_vocabulary():
    out = run(evidence=[coco_frame("frame-001", det("chair", 0.7, model="efficientdet-lite0"))])
    assert out.status == "needs_evidence"
    assert out.undetectable_by == ["efficientdet-lite0"]
    assert "cannot recognise a fire extinguisher" in out.spoken_response
    # Once the vision model looks, its finding counts as evidence.
    out = run(evidence=[coco_frame("frame-001",
                                   det("fire extinguisher", 0.82, model=GEMMA, presentation="physical"))])
    assert out.status == "candidate"


def test_field_curtain_vs_door_competing_labels():
    region = [0.3, 0.1, 0.3, 0.8]
    out = run(objective="Find the door",
              evidence=[frame("frame-001",
                              det("door", 0.6, model=GEMMA, region=region, presentation="physical"),
                              det("curtain", 0.7, model=GEMMA, region=region, presentation="physical"))])
    assert out.status == "contradicted"
    assert {h.label for h in out.hypotheses} == {"door", "curtain"}
    out = run(objective="Find a curtain", evidence=[coco_frame("frame-001")])
    assert out.undetectable_by == ["efficientdet-lite0"] and out.status == "needs_evidence"


def test_field_cable_car_poster_is_not_a_cable_car():
    out = run(objective="Find a cable car",
              evidence=[frame("frame-001", det("cable car", 0.93, model=GEMMA, presentation="depicted",
                                               desc="cable car printed on a wall poster")),
                        frame("frame-002", det("cable car", 0.9, model=GEMMA, presentation="depicted"))])
    assert out.status == "needs_evidence"
    h = out.hypotheses[0]
    assert h.presentation == "depicted" and h.depicts_objective and not h.matches_objective
    assert "appears to be a picture of one" in out.spoken_response
    assert out.next_capture.startswith("Look beyond the picture")


def test_field_reflection_is_not_the_object():
    out = run(evidence=[frame("frame-001", det("fire extinguisher", 0.88, model=GEMMA,
                                               presentation="reflection"))])
    assert out.status == "needs_evidence"
    assert "reflection of one" in out.spoken_response
    assert out.next_capture.startswith("Turn away from the reflective surface")


def test_field_reflection_vs_direct_conflict():
    region = [0.5, 0.2, 0.1, 0.3]
    out = run(evidence=[frame("frame-001",
                              det("fire extinguisher", 0.85, model="yolo", region=region),
                              det("fire extinguisher", 0.8, model=GEMMA, region=region,
                                  presentation="reflection"))])
    assert out.status == "contradicted"
    assert out.contradictions[0].kind == "presentation_conflict"
