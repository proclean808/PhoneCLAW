plugins {
    kotlin("jvm") version "2.0.21"
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.9.0")
    testImplementation(kotlin("test"))
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    // Test-only: the exhaustiveness assertion over ShellIntent's sealed
    // hierarchy needs sealedSubclasses. Deliberately not a main dependency —
    // production code must never reflect over the intent hierarchy.
    testImplementation(kotlin("reflect"))
}

tasks.test {
    useJUnitPlatform()
    testLogging { events("passed", "failed", "skipped") }
}
