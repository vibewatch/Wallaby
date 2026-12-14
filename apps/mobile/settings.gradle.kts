pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "WallabyMobile"

// The shared core (Kotlin Multiplatform) and the Android app; the iOS app in ios/ links the core as a framework.
include(":shared", ":android")
