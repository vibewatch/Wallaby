import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.plugin.mpp.KotlinNativeTarget

plugins {
    id("org.jetbrains.kotlin.multiplatform")
    id("org.jetbrains.kotlin.plugin.serialization")
}

/**
 * Wallaby's mobile core, shared by the Android and iOS apps: the API client, the reader document,
 * the library list, and the natural voice (speech plans, word timing, narration). The JVM target
 * is what Android uses; iOS gets a framework, WallabyCore.
 */
kotlin {
    // Android runs Java 17 bytecode, like the app module.
    jvm { compilerOptions.jvmTarget.set(JvmTarget.JVM_17) }

    val ios = listOf(iosArm64(), iosSimulatorArm64())
    ios.forEach { target: KotlinNativeTarget ->
        target.binaries.framework {
            baseName = "WallabyCore"
            isStatic = true
        }
    }

    compilerOptions {
        freeCompilerArgs.add("-Xexpect-actual-classes")
    }

    sourceSets {
        commonMain.dependencies {
            api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
            implementation("org.jetbrains.kotlinx:atomicfu:0.33.0")
            implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
            implementation("org.jetbrains.kotlinx:kotlinx-datetime:0.8.0")
            implementation("io.ktor:ktor-client-core:3.6.2")
            api("com.squareup.okio:okio:3.18.2")
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
            implementation("com.squareup.okio:okio-fakefilesystem:3.18.2")
        }
        jvmMain.dependencies {
            implementation("io.ktor:ktor-client-okhttp:3.6.2")
            // The app brings ONNX Runtime: onnxruntime-android on phones, the JVM build in tests.
            compileOnly("com.microsoft.onnxruntime:onnxruntime:1.32.0")
        }
        jvmTest.dependencies {
            implementation("com.microsoft.onnxruntime:onnxruntime:1.32.0")
            implementation("io.ktor:ktor-client-mock:3.6.2")
        }
        iosMain.dependencies {
            implementation("io.ktor:ktor-client-darwin:3.6.2")
        }
    }
}

tasks.withType<JavaCompile>().configureEach { options.release.set(17) }

// The voice model the JVM tests run, fetched (and checked) by the Android app's build.
tasks.withType<Test>().configureEach {
    dependsOn(":android:fetchVoice")
    systemProperty("wallaby.voice", rootProject.layout.projectDirectory.dir("android/build/generated/voice/paradee").asFile.absolutePath)
    // The Chinese voice is a 127 MB download the build does not fetch; KokoroModelTest runs when
    // WALLABY_KOKORO_DIR names a directory with model_int8.onnx and zf_001.bin, and is skipped otherwise.
    systemProperty("wallaby.kokoro", providers.environmentVariable("WALLABY_KOKORO_DIR").orNull ?: "")
}
