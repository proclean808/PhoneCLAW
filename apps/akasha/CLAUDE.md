# Claude Code Builder Contract

You are the implementation owner for Akasha Human Design Studio.

## Operating mode

- Inspect the repository before editing.
- Preserve working behavior and user-authored design unless the task explicitly changes it.
- Implement, run `npm test`, run `npm run check`, fix failures, and report evidence.
- Never expose `XAI_API_KEY` in browser code, logs, fixtures, commits, or screenshots.
- The browser may obtain only a short-lived token from `POST /api/voice-session`.
- Do not claim the approximate in-browser chart calculation is ephemeris-grade.
- Human Design is framed as a self-observation framework, not medical, legal, financial, or scientific fact.
- Do not fabricate runtime status, chart details, successful tool actions, tests, or deployments.

## Canonical runtime

- Front end: static HTML/CSS/JS in `public/index.html`.
- Voice: xAI Realtime Voice via an ephemeral credential minted by `api/voice-session.js`.
- Permanent credential: server environment variable `XAI_API_KEY` only.
- Local fallback remains functional when voice is unavailable.
- Deployment target: Vercel.

## Acceptance gate

1. Static syntax checks pass.
2. Unit tests pass.
3. No permanent credentials appear under tracked files.
4. `/api/voice-session` rejects unsupported methods and disallowed origins.
5. Browser source calls the same-origin endpoint only.
6. Voice failure degrades to a clear, usable local state.
7. Mobile layout and microphone initiation remain explicit user actions.

Read `docs/BUILD_SPEC.md` before material UI or architecture changes.
