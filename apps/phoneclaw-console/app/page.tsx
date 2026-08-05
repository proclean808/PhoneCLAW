import { readVerification } from "@/lib/verification";

export default function Home() {
  const report = readVerification();
  return (
    <main>
      <h1>Milestone: PHONECLAW_DEX_D0</h1>
      {report === null ? (
        <p>
          <strong>NOT_VERIFIED</strong> — no machine verification report is present in this build.
        </p>
      ) : (
        <>
          <p>
            Commit <code>{report.commit_sha}</code>, generated {report.generated_at}
          </p>
          <ul>
            <li>Debug build: <strong>{report.android.debug_build}</strong></li>
            <li>Release build: <strong>{report.android.release_build}</strong></li>
            <li>
              Unit tests: {report.android.unit_tests.passed} passed,{" "}
              {report.android.unit_tests.failed} failed
            </li>
            <li>
              Instrumentation device: <strong>{report.android.instrumentation_tests.device}</strong>
            </li>
            <li>Physical S26 acceptance: <strong>{report.physical_s26_acceptance}</strong></li>
          </ul>
        </>
      )}
      <p style={{ fontSize: "0.85rem", opacity: 0.75 }}>
        NOT_RUN means no evidence exists. It is never a pass. This page cannot alter the report.
      </p>
    </main>
  );
}
