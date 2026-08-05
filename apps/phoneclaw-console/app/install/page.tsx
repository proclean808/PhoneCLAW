export default function Install() {
  return (
    <main>
      <h1>Install on S26</h1>
      <pre style={{ overflowX: "auto" }}>{`cd apps/android-phoneclaw
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk`}</pre>
      <p>
        Physical-device acceptance is a separately recorded gate. Emulator results are never
        reported as physical verification. See docs/INSTALL_S26.md.
      </p>
      <p><strong>Vercel does not build or host the APK.</strong></p>
    </main>
  );
}
