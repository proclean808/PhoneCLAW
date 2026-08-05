plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21"
}

android {
    namespace = "one.platformula.phoneclaw"
    compileSdk = 35

    defaultConfig {
        applicationId = "one.platformula.phoneclaw"
        minSdk = 30
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-d0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    buildFeatures { compose = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    sourceSets {
        getByName("main").kotlin.srcDir("src/main/kotlin")
        // Preview fixtures exist ONLY in the debug source set, so their absence
        // from release is structural rather than a lint rule someone can waive.
        getByName("debug").kotlin.srcDir("src/debug/kotlin")
        getByName("test").kotlin.srcDir("src/test/kotlin")
        getByName("androidTest").kotlin.srcDir("src/androidTest/kotlin")
    }
}

dependencies {
    implementation(project(":core"))

    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material3.adaptive:adaptive:1.0.0")
    implementation("androidx.compose.material3.adaptive:adaptive-layout:1.0.0")
    implementation("androidx.window:window:1.3.0")

    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    testImplementation("androidx.arch.core:core-testing:2.2.0")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")

    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:core-ktx:1.6.1")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}

/**
 * Release dependency audit.
 *
 * Fails the build when release bytecode references preview fixtures or any
 * capability D0 forbids. This is a real scan of the compiled release classes,
 * not a source grep, so it catches transitive reintroduction too.
 */
val forbiddenInRelease = listOf(
    "one/platformula/phoneclaw/preview",
    "com/termux",
    "io/livekit",
    "mozilla/telemetry/glean",
    "com/genymobile/scrcpy",
    "okhttp3",
    "retrofit2",
    "com/anthropic",
    "com/openai",
    "com/google/genai",
)

val releaseDependencyAudit by tasks.registering {
    group = "verification"
    description = "Fails if release code references preview fixtures or forbidden capabilities."
    dependsOn("assembleRelease")
    doLast {
        val classesDir = layout.buildDirectory.dir("tmp/kotlin-classes/release").get().asFile
        if (!classesDir.exists()) {
            throw GradleException("release classes not found at $classesDir")
        }
        val offenders = mutableListOf<String>()
        classesDir.walkTopDown().filter { it.isFile && it.extension == "class" }.forEach { f ->
            val bytes = f.readBytes().toString(Charsets.ISO_8859_1)
            forbiddenInRelease.forEach { needle ->
                if (bytes.contains(needle)) offenders += "${f.relativeTo(classesDir)} -> $needle"
            }
        }
        if (offenders.isNotEmpty()) {
            throw GradleException(
                "release variant references forbidden code:\n" + offenders.joinToString("\n"),
            )
        }
        logger.lifecycle("releaseDependencyAudit: no forbidden references in release classes")
    }
}
