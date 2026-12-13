plugins {
    // Android Gradle plugin 9 compiles Kotlin itself; the Compose plugin adds the Compose compiler.
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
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

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20260814")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
}
