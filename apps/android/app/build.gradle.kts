import java.net.URI
import java.security.MessageDigest

plugins {
    // Android Gradle plugin 9 compiles Kotlin itself; the Compose plugin adds the Compose compiler.
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

/**
 * The natural voice: Paradee-8M v1.3 int8 (Apache-2.0), the model the web reader runs, pinned
 * to the same Hugging Face revision and hashes as apps/web/scripts/fetch-tts-assets.mjs. Taken
 * from the web app's copy when it has been fetched, otherwise downloaded; either way checked.
 */
abstract class FetchVoice : DefaultTask() {
    @get:Input abstract val files: MapProperty<String, String>
    @get:Input abstract val baseUrl: Property<String>
    @get:Internal abstract val localCopy: DirectoryProperty
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun fetch() {
        val target = outputDirectory.get().asFile.resolve("paradee")
        target.mkdirs()
        for ((source, expected) in files.get()) {
            val name = source.substringAfterLast('/')
            val file = target.resolve(name)
            if (file.isFile && sha256(file.readBytes()) == expected) continue
            val local = localCopy.get().asFile.resolve(name)
            val bytes = if (local.isFile && sha256(local.readBytes()) == expected) local.readBytes()
            else URI("${baseUrl.get()}/$source").toURL().openStream().use { it.readBytes() }
            val actual = sha256(bytes)
            check(actual == expected) { "$source has SHA-256 $actual, expected $expected" }
            file.writeBytes(bytes)
        }
    }

    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

val fetchVoice = tasks.register<FetchVoice>("fetchVoice") {
    files.set(mapOf(
        "config.json" to "021428dbdf35d2cc1d25f66e012ca2fef0439326eb3d60bea79955e223fdd713",
        "onnx/paradee_int8.onnx" to "f68ed87562d040693dd0dd34e99c11b35ca24294e2149b840503bd1f25a2199f",
        "LICENSE" to "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    ))
    baseUrl.set(providers.environmentVariable("WALLABY_TTS_MODEL_BASE_URL")
        .orElse("https://huggingface.co/sahilmahendrakar/Paradee-8M-v1.3/resolve/b569f5efb789af5ba643a44af348427242ceb784"))
    localCopy.set(rootProject.layout.projectDirectory.dir("../web/public/tts/paradee-8m-v1.3"))
    outputDirectory.set(layout.buildDirectory.dir("generated/voice"))
}

androidComponents {
    onVariants { variant -> variant.sources.assets?.addGeneratedSourceDirectory(fetchVoice, FetchVoice::outputDirectory) }
}

// Release signing comes from the environment, so no key material lives in the repository.
val keystorePath = providers.environmentVariable("WALLABY_ANDROID_KEYSTORE").orNull
val hasReleaseSigning = keystorePath != null && file(keystorePath).isFile

android {
    namespace = "com.vibewatch.wallaby"
    compileSdk {
        // Compose 1.13 requires the 37.1 platform.
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "com.vibewatch.wallaby"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk {
            // ONNX Runtime's native library is 36-45 MB per ABI. Phones are 64-bit Arm (Google Play
            // requires 64-bit), and x86_64 covers the emulator.
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(keystorePath!!)
                storePassword = providers.environmentVariable("WALLABY_ANDROID_KEYSTORE_PASSWORD").orNull
                keyAlias = providers.environmentVariable("WALLABY_ANDROID_KEY_ALIAS").orNull
                keyPassword = providers.environmentVariable("WALLABY_ANDROID_KEY_PASSWORD").orNull
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (hasReleaseSigning) signingConfig = signingConfigs.getByName("release")
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        // org.json is provided by Android at runtime; unit tests use the real implementation below.
        unitTests.isReturnDefaultValues = true
    }

    packaging {
        // Compressed in the APK, ONNX Runtime downloads at about a third of its size; Android
        // extracts it once at install.
        jniLibs.useLegacyPackaging = true
    }

    androidResources {
        // The model is read whole into ONNX Runtime; storing it uncompressed skips inflating 8 MB.
        noCompress += "onnx"
    }
}

// Unit tests run the voice on the JVM build of ONNX Runtime, which has the same Java API as the
// Android one, against the fetched model.
configurations.matching { it.name.endsWith("UnitTestRuntimeClasspath") }.configureEach {
    exclude(group = "com.microsoft.onnxruntime", module = "onnxruntime-android")
}

tasks.withType<Test>().configureEach {
    dependsOn(fetchVoice)
    systemProperty("wallaby.voice", fetchVoice.get().outputDirectory.get().asFile.resolve("paradee").absolutePath)
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.11.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.browser:browser:1.10.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20260814")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
    testImplementation("com.microsoft.onnxruntime:onnxruntime:1.32.0")

    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
}
