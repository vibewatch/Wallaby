# Only for running instrumented tests against the minified release build (-Pwallaby.testBuildType=release).
# The test APK shares the app's classpath, so it needs the libraries R8 would otherwise strip from the app.
# The app's own code is shrunk with the real rules, which is what the test guards.
-keep class kotlin.** { *; }
-keep class kotlinx.coroutines.** { *; }
-keep class androidx.tracing.** { *; }
# What VoiceModelTest calls directly, so R8 does not inline it away from under the test.
-keep class com.vibewatch.wallaby.speech.VoiceModel { *; }
-keep class com.vibewatch.wallaby.speech.VoiceModel$* { *; }
-keep class com.vibewatch.wallaby.core.speech.** { public *; }
