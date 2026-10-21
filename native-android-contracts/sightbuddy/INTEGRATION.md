# Sight Buddy fork + PlatFormula reconciliation

Donor: [DrophouseLtd/SightBuddy](https://github.com/DrophouseLtd/SightBuddy)
- License **MIT**, verified from `LICENSE` (© 2026 Drophouse Ltd) at commit `578771d` (2026-09-23).
- Bundled components keep their own licenses (`THIRD_PARTY_NOTICES.md`): AndroidX / TFLite /
  EfficientDet-Lite0 / LiteRT-LM (Apache-2.0), sherpa-onnx (Apache-2.0), ONNX Runtime (MIT),
  ML Kit Text Recognition (ML Kit ToS). Gemma 4 E2B (Apache-2.0), Whisper (MIT) and Silero VAD (MIT)
  are user-initiated downloads.
- Fork obligations: keep `LICENSE` and `THIRD_PARTY_NOTICES.md`; change `applicationId`
  (`com.drophouse.sightbuddy` in `app/build.gradle.kts`), app name and branding; leave
  `google-services.json` out (Crashlytics stays inert).
- Build: JDK 17+, Android SDK 36, `./gradlew assembleDevDebug` / `assembleProdRelease`.
  minSdk 30, arm64. Upstream has GitHub Actions CI (`.github/workflows/ci.yml`), so a fork
  produces APKs without a local SDK.

## Finding that changes the plan

Sight Buddy's **Find objects** mode runs EfficientDet-Lite0, which only knows the **80 COCO
classes** (`features/vision/CocoObjects.kt`). COCO has *no* fire extinguisher, curtain,
poster or cable car. Today, asking for any of those ends in
`ObjectCommandResolver.ResolveResult.Unavailable` ("not on the list").
So the four field cases cannot be served by the on-device detector at all; they need the
vision model (local Gemma 4 E2B or the user's OpenAI key) to produce findings, with the
reconciler deciding what may be said.

## Wiring (files in the fork)

| Step | Where | Change |
|---|---|---|
| 1 | `features/reconcile/ReconcileClient.kt` | Copy [`ReconcileClient.kt`](ReconcileClient.kt) here. |
| 2 | `AppController.answerFindCommand` | On `ResolveResult.Unavailable`, instead of replying "not on list": capture a frame, build the body with `VisionFindings.requestBody(...)`, answer it through `OpenAiTransport` (same path as `ImageChatViewModel.callOpenAIVision`, which already falls back to `LocalAnswerer`/Gemma), parse with `VisionFindings.parse`, then `ReconcileClient.reconcile(...)`. |
| 3 | `AppController` Find loop (`Activate` path) | Per captured frame, also pass `DetectorFindings.from(tfliteDetections)` into the same `Capture`, so COCO detections and vision findings share one evidence id (model agreement on one frame ≠ independent verification). |
| 4 | Narration | Speak `ReconcileResult.spokenResponse` through `TTSService`; never the model's raw reply. If `nextCapture != null`, keep the session open and capture again; feed the previous output's `observations` back as `priorObservations`. |
| 5 | Corrections | "That's not it" / "Yes, that's it" → `Correction(action = "reject" / "confirm", targetLabel = …)`, stored with the chat in Memories. |
| 6 | Menu | Reduce the feature bar to Describe (Image chat), Read (Text chat), Find, Ask, Settings with the existing per-feature show/hide (`CocoObjectVisibility`, Settings). |
| 7 | Settings | Add "Reconciler URL". Default `http://127.0.0.1:8001` (control plane running on the phone in Termux); the preview proxy URL for development. |

The image never leaves the phone in this flow: `/api/reconcile` receives labels, confidences,
regions and an opaque `uri`, not pixels.

## Field cases (backend behaviour, tested in `backend/tests/test_reconciliation.py`)

| Case | Input | Reconciler output |
|---|---|---|
| Extinguisher | COCO-only frame | `needs_evidence`, `undetectable_by: ["efficientdet-lite0"]`, says the detector can't recognise it. With a Gemma `physical` finding ≥ 0.5 → `candidate`; two separate frames ≥ 0.8 → `identified`. |
| Curtain | "Find the door"; door 0.6 and curtain 0.7 on the same region | `contradicted`, both hypotheses kept, asks for a closer, well-lit view. |
| Cable car poster | cable car, `presentation: depicted` in two frames | `needs_evidence` (pictures never count as the object), "appears to be a picture of one", next: look beyond the picture. |
| Reflection | extinguisher, `presentation: reflection` | `needs_evidence`, "appears to be a reflection of one", next: turn away from the reflective surface. Direct and reflection on the same region → `contradicted` (`presentation_conflict`). |

## Not yet verified

- The Kotlin file is a source contract: it has not been compiled against the fork.
- No APK has been built here (this container cannot reach the Android SDK host).
- Whether Gemma 4 E2B reliably fills `presentation` for posters/reflections, latency per
  capture, and thermal load need device testing on the four cases.
