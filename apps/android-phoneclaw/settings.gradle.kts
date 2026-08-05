// PhoneCLAW DeX Shell D0.
//
// Two modules, split on a real boundary rather than a convenience one:
//
//   :core  pure Kotlin/JVM — ledger, projection, shell state and intents.
//          No Android dependency, so the authoritative logic is testable on
//          any JVM without an emulator or the Android SDK.
//   :app   Android/Compose — Activity, bound service, adaptive UI.
//
// :app is included only when an Android SDK is present. Without one, AGP
// cannot configure at all and would fail the whole build, hiding :core's
// results. This keeps `gradle :core:test` honest in a headless environment.
pluginManagement {
    repositories {
        gradlePluginPortal()
        google()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "android-phoneclaw"

include(":core")

val androidSdkPresent = listOfNotNull(
    System.getenv("ANDROID_HOME"),
    System.getenv("ANDROID_SDK_ROOT"),
    file("local.properties").takeIf { it.exists() }?.let {
        java.util.Properties().apply { it.inputStream().use(::load) }.getProperty("sdk.dir")
    },
).any { File(it).isDirectory }

if (androidSdkPresent) {
    include(":app")
} else {
    logger.lifecycle(
        "android-phoneclaw: no Android SDK found — :app excluded from this build. " +
            ":core still configures and tests.",
    )
}
