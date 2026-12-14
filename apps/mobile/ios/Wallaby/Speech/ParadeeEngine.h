// The natural voice's models on ONNX Runtime's C API: Paradee-8M (English), the graph the web reader
// and the Android app run, and Kokoro v1.1-zh (Chinese). Plain C so the same file is checked on any
// machine; Swift wraps it.
#ifndef PARADEE_ENGINE_H
#define PARADEE_ENGINE_H

#include <stddef.h>
#include <stdint.h>

typedef struct ParadeeEngine ParadeeEngine;

/// Loads [model] (already given the durations output); NULL on failure, with the reason in [error].
ParadeeEngine *paradee_engine_create(const void *model, size_t length, int threads, char *error, size_t error_size);

/// Speaks one row of token ids. On success returns 0 and malloc'd arrays the caller frees with paradee_free.
int paradee_engine_run(ParadeeEngine *engine, const int64_t *ids, size_t count, int64_t voice, float speed,
                       float **waveform, size_t *waveform_count, float **durations, size_t *durations_count,
                       char *error, size_t error_size);

/// Speaks one row with a 256-float style vector, for models that take `style` (Kokoro v1.1-zh) instead of a speaker number.
int paradee_engine_run_style(ParadeeEngine *engine, const int64_t *ids, size_t count, const float *style, float speed,
                             float **waveform, size_t *waveform_count, float **durations, size_t *durations_count,
                             char *error, size_t error_size);

void paradee_free(void *pointer);
void paradee_engine_destroy(ParadeeEngine *engine);

#endif
