# The API client reads JSON by field name, so nothing in it depends on reflection.

# ONNX Runtime's native library finds its Java classes and members by name over JNI.
-keep class ai.onnxruntime.** { *; }
# Its telemetry is removed from the manifest, so its Android-only classes are never loaded.
-dontwarn ai.onnxruntime.telemetry.**
