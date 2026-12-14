package com.vibewatch.wallaby.core.speech

/** Paradee-8M v1.3's graph names, the same on every platform that runs it. */
object Paradee {
    const val WAVEFORM = "waveform"
    /** Per-token durations, 600 samples (25 ms) per frame; not an output until [OnnxGraph.withOutput] adds it. */
    const val DURATIONS = "/Clip_output_0"
    const val MODEL_FILE = "paradee_int8.onnx"
}
