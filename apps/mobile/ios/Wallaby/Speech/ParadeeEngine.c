#include "ParadeeEngine.h"

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if __has_include(<onnxruntime/onnxruntime_c_api.h>)
#include <onnxruntime/onnxruntime_c_api.h>
#else
#include <onnxruntime_c_api.h>
#endif

#define WAVEFORM "waveform"
// Paradee-8M's durations, added as an output by OnnxGraph; Kokoro's graph has its own.
#define DURATIONS "/Clip_output_0"
#define KOKORO_DURATIONS "duration"
#define STYLE_SIZE 256

struct ParadeeEngine {
    const OrtApi *api;
    OrtEnv *env;
    OrtSession *session;
    OrtMemoryInfo *memory;
    int takes_voice;
    // Kokoro takes a 256-float style vector instead of a speaker number, and names its durations "duration".
    int takes_style;
    const char *durations;
    pthread_mutex_t lock;
};

static int failed(const OrtApi *api, OrtStatus *status, char *error, size_t error_size) {
    if (status == NULL) return 0;
    if (error && error_size) snprintf(error, error_size, "%s", api->GetErrorMessage(status));
    api->ReleaseStatus(status);
    return 1;
}

static void say(char *error, size_t error_size, const char *message) {
    if (error && error_size) snprintf(error, error_size, "%s", message);
}

void paradee_engine_destroy(ParadeeEngine *engine) {
    if (!engine) return;
    if (engine->memory) engine->api->ReleaseMemoryInfo(engine->memory);
    if (engine->session) engine->api->ReleaseSession(engine->session);
    if (engine->env) engine->api->ReleaseEnv(engine->env);
    pthread_mutex_destroy(&engine->lock);
    free(engine);
}

ParadeeEngine *paradee_engine_create(const void *model, size_t length, int threads, char *error, size_t error_size) {
    const OrtApiBase *base = OrtGetApiBase();
    const OrtApi *api = base ? base->GetApi(ORT_API_VERSION) : NULL;
    if (!api) { say(error, error_size, "ONNX Runtime is not available"); return NULL; }
    ParadeeEngine *engine = calloc(1, sizeof(ParadeeEngine));
    if (!engine) { say(error, error_size, "Out of memory"); return NULL; }
    engine->api = api;
    pthread_mutex_init(&engine->lock, NULL);

    // No usage reports to Microsoft: the variable stops the telemetry provider starting, the call stops events.
    setenv("ORT_DISABLE_TELEMETRY", "1", 1);
    if (failed(api, api->CreateEnv(ORT_LOGGING_LEVEL_WARNING, "wallaby", &engine->env), error, error_size)) goto fail;
    if (failed(api, api->DisableTelemetryEvents(engine->env), error, error_size)) goto fail;

    OrtSessionOptions *options = NULL;
    if (failed(api, api->CreateSessionOptions(&options), error, error_size)) goto fail;
    OrtStatus *status = api->SetIntraOpNumThreads(options, threads > 0 ? threads : 2);
    // Threads sleep between runs instead of spinning: a paragraph is made, then played for many seconds.
    if (!status) status = api->AddSessionConfigEntry(options, "session.intra_op.allow_spinning", "0");
    if (!status) status = api->SetSessionGraphOptimizationLevel(options, ORT_ENABLE_ALL);
    if (!status) status = api->CreateSessionFromArray(engine->env, model, length, options, &engine->session);
    api->ReleaseSessionOptions(options);
    if (failed(api, status, error, error_size)) goto fail;

    if (failed(api, api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &engine->memory), error, error_size)) goto fail;

    // Some exports of the model take the speaker as an input, others are one speaker per file.
    OrtAllocator *allocator = NULL;
    size_t inputs = 0;
    if (failed(api, api->GetAllocatorWithDefaultOptions(&allocator), error, error_size)) goto fail;
    if (failed(api, api->SessionGetInputCount(engine->session, &inputs), error, error_size)) goto fail;
    for (size_t i = 0; i < inputs; i++) {
        char *name = NULL;
        if (failed(api, api->SessionGetInputName(engine->session, i, allocator, &name), error, error_size)) goto fail;
        if (strcmp(name, "voice") == 0) engine->takes_voice = 1;
        if (strcmp(name, "style") == 0) engine->takes_style = 1;
        failed(api, api->AllocatorFree(allocator, name), NULL, 0);
    }
    engine->durations = DURATIONS;
    size_t outputs = 0;
    if (failed(api, api->SessionGetOutputCount(engine->session, &outputs), error, error_size)) goto fail;
    for (size_t i = 0; i < outputs; i++) {
        char *name = NULL;
        if (failed(api, api->SessionGetOutputName(engine->session, i, allocator, &name), error, error_size)) goto fail;
        if (strcmp(name, KOKORO_DURATIONS) == 0) engine->durations = KOKORO_DURATIONS;
        failed(api, api->AllocatorFree(allocator, name), NULL, 0);
    }
    return engine;

fail:
    paradee_engine_destroy(engine);
    return NULL;
}

static float *copy_floats(const OrtApi *api, OrtValue *value, size_t *count, char *error, size_t error_size) {
    OrtTensorTypeAndShapeInfo *info = NULL;
    ONNXTensorElementDataType type = ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT;
    if (failed(api, api->GetTensorTypeAndShape(value, &info), error, error_size)) return NULL;
    OrtStatus *status = api->GetTensorElementType(info, &type);
    if (!status) status = api->GetTensorShapeElementCount(info, count);
    api->ReleaseTensorTypeAndShapeInfo(info);
    if (failed(api, status, error, error_size)) return NULL;
    void *data = NULL;
    if (failed(api, api->GetTensorMutableData(value, &data), error, error_size)) return NULL;
    float *copy = malloc((*count ? *count : 1) * sizeof(float));
    if (!copy) { say(error, error_size, "Out of memory"); return NULL; }
    if (type == ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64) {
        // Kokoro's durations are whole frames.
        const int64_t *frames = data;
        for (size_t i = 0; i < *count; i++) copy[i] = (float)frames[i];
    } else {
        memcpy(copy, data, *count * sizeof(float));
    }
    return copy;
}

static int run(ParadeeEngine *engine, const int64_t *ids, size_t count, int64_t voice, const float *style, float speed,
               float **waveform, size_t *waveform_count, float **durations, size_t *durations_count,
               char *error, size_t error_size) {
    const OrtApi *api = engine->api;
    int64_t ids_shape[2] = {1, (int64_t)count};
    int64_t style_shape[2] = {1, STYLE_SIZE};
    int64_t one[1] = {1};
    int64_t voice_value[1] = {voice};
    float speed_value[1] = {speed};
    OrtValue *values[3] = {NULL, NULL, NULL};
    OrtValue *outputs[2] = {NULL, NULL};
    const char *input_names[3] = {"input_ids", "speed", engine->takes_style ? "style" : "voice"};
    const char *output_names[2] = {WAVEFORM, engine->durations};
    size_t input_count = engine->takes_style || engine->takes_voice ? 3 : 2;
    int result = 1;
    *waveform = NULL;
    *durations = NULL;
    if (engine->takes_style && !style) {
        say(error, error_size, "This voice model needs a style vector");
        return 1;
    }

    pthread_mutex_lock(&engine->lock);
    if (failed(api, api->CreateTensorWithDataAsOrtValue(engine->memory, (void *)ids, count * sizeof(int64_t), ids_shape, 2,
                                                        ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &values[0]), error, error_size)) goto done;
    if (failed(api, api->CreateTensorWithDataAsOrtValue(engine->memory, speed_value, sizeof(speed_value), one, 1,
                                                        ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &values[1]), error, error_size)) goto done;
    if (engine->takes_style) {
        if (failed(api, api->CreateTensorWithDataAsOrtValue(engine->memory, (void *)style, STYLE_SIZE * sizeof(float), style_shape, 2,
                                                            ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &values[2]), error, error_size)) goto done;
    } else if (engine->takes_voice &&
               failed(api, api->CreateTensorWithDataAsOrtValue(engine->memory, voice_value, sizeof(voice_value), one, 1,
                                                                ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &values[2]), error, error_size)) goto done;
    if (failed(api, api->Run(engine->session, NULL, input_names, (const OrtValue *const *)values, input_count,
                             output_names, 2, outputs), error, error_size)) goto done;
    *waveform = copy_floats(api, outputs[0], waveform_count, error, error_size);
    if (!*waveform) goto done;
    *durations = copy_floats(api, outputs[1], durations_count, error, error_size);
    if (!*durations) { free(*waveform); *waveform = NULL; goto done; }
    result = 0;

done:
    for (int i = 0; i < 3; i++) if (values[i]) api->ReleaseValue(values[i]);
    for (int i = 0; i < 2; i++) if (outputs[i]) api->ReleaseValue(outputs[i]);
    pthread_mutex_unlock(&engine->lock);
    return result;
}

int paradee_engine_run(ParadeeEngine *engine, const int64_t *ids, size_t count, int64_t voice, float speed,
                       float **waveform, size_t *waveform_count, float **durations, size_t *durations_count,
                       char *error, size_t error_size) {
    return run(engine, ids, count, voice, NULL, speed, waveform, waveform_count, durations, durations_count, error, error_size);
}

int paradee_engine_run_style(ParadeeEngine *engine, const int64_t *ids, size_t count, const float *style, float speed,
                             float **waveform, size_t *waveform_count, float **durations, size_t *durations_count,
                             char *error, size_t error_size) {
    return run(engine, ids, count, 0, style, speed, waveform, waveform_count, durations, durations_count, error, error_size);
}

void paradee_free(void *pointer) { free(pointer); }
