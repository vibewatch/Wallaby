# Listening

Every client reads articles aloud with the same neural voices, run on the
reader's own device with ONNX Runtime. The server never makes article audio.
It only plans speech for clients that can't turn text into the model's input
themselves.

| Language | Model | Size | Ships with |
| --- | --- | --- | --- |
| English (four US and UK voices) | Paradee-8M v1.3, int8 | 8.5 MB | Every client: the web serves it from `/tts/`; the apps bundle it |
| Chinese (six Mandarin voices) | Kokoro-82M v1.1-zh | int8 127 MB for phones, float32 339 MB for browsers | No client: downloaded once from the instance on first use |

Articles in other languages use the browser's or the phone's own voices.

## Who does what

```mermaid
flowchart LR
  subgraph Server
    SP[lib/listening/speech-plans.ts<br/>eSpeak-NG for English, jieba for Chinese]
    SC[(SpeechPlanCache<br/>gzipped, per entry, voice, model)]
    SM[/api/speech-models<br/>Kokoro files, SHA-256 checked/]
  end
  subgraph Browser
    BE[English: phonemize in a Web Worker<br/>Paradee via onnxruntime-web]
    BZ[Chinese: plan from server<br/>Kokoro float32 in a worker]
  end
  subgraph Phones
    PS[Plan from server<br/>Paradee bundled, Kokoro int8 downloaded]
  end
  SP --- SC
  SP -- "GET /api/entries/:id/speech (ETag)" --> BZ & PS
  SM --> BZ & PS
```

- **English in the browser.** `lib/ondevice-tts/` runs a Web Worker. The worker
  turns text into phonemes with eSpeak-NG compiled to WebAssembly, runs
  Paradee-8M on ONNX Runtime Web, and reads each word's timing from the
  model's duration output. `queue.ts` renders one paragraph, or one podcast
  turn, ahead of the one playing.
- **Everything else.** The phone apps, and Chinese in the browser, ask the
  server for a *speech plan*. For each paragraph, it lists the model's input
  tokens and which tokens each word (or Chinese character) is spoken in. The
  device runs the model and times each word from the per-token durations, so
  words light up in exactly the same place on every client.

## Speech plans

`GET /api/entries/:id/speech` ([reference](../reference/api.md#get-apientriesidspeech))
returns paragraphs in pages, or the whole article with `all=1`.
`GET /api/ai/artifacts/:id/speech` returns the turns of an audio overview.

- **Planning.** English is planned with eSpeak-NG and Chinese with the
  front-end in `lib/ondevice-tts/zh/`. A paragraph is planned when it is first
  asked for, one chunk at a time per process.
- **Caching.** Plans are keyed by entry, voice, model, and the SHA-256 of the
  article's paragraphs. They are kept in memory for recent articles and
  gzipped in `SpeechPlanCache`, so they survive restarts. Responses carry an
  `ETag`, so a phone refreshing its offline copy gets `304 Not Modified`.
- **Plans made ahead.** The worker (`lib/listening/warm.ts`) plans articles in
  listen queues before anyone presses Play.
- **Cost.** Measured with `npx tsx scripts/speech-plan-benchmark.ts` (in
  `apps/web`) on the development VM, Node 26:
  - English, first time: a 240-paragraph article (63,852 characters) took
    73.5 s, about 306 ms a paragraph, because eSpeak-NG in WebAssembly
    synthesizes each sentence to read its phonemes. The plan was 568 KB of
    JSON, 27 KB gzipped.
  - Reading that plan back from the database took 9 ms; a request answered
    from memory takes well under 50 ms.
  - Chinese (jieba, pinyin-pro, and tone sandhi, no synthesis): 100 news
    paragraphs of 78 characters took 186 ms, 1.9 ms a paragraph, and made
    215 KB of plan JSON.

## The Chinese voice

- **Front-end.** `lib/ondevice-tts/zh/` is a TypeScript port of misaki's v1.1
  Chinese G2P (Apache-2.0, from PaddleSpeech):
  - jieba (`jieba-wasm`) segments and tags the text;
  - pinyin-pro reads each character in context;
  - tone sandhi (不/一, neutral tone, third tone) and erhua follow misaki;
  - numbers are spelled out;
  - Latin words go through the English phonemizer.

  Every character keeps the tokens it is spoken in, so devices light up one
  character at a time.
- **Model files.** `lib/ondevice-tts/speech-models.ts` pins every file to a
  Hugging Face revision and SHA-256, in one place. `model-store.ts` fetches
  each file once into `WALLABY_SPEECH_MODEL_DIR`, checks it, and serves it at
  `/api/speech-models/…`. Devices check the same hash before they keep a file,
  and phones download it only on unmetered networks. Operators can set a
  mirror ([AI and billing](../operations/ai-and-billing.md#voices)).
- **Speed.**
  - On the development VM's x86 CPU, the int8 graph spoke 2.8 s of speech in
    1.7 s on four threads (about 0.6× real time).
  - Through the iOS app's C runner, it spoke 2.0 s in 1.25 s.
  - On the Android emulator, it spoke 2.0 s in 4.1 s.
  - In ONNX Runtime Web's single-threaded WebAssembly, float32 runs about 2.4×
    slower than real time (int8 is far slower still), so browsers use float32
    and pause between paragraphs.
  - Real phones have not been measured yet.

## On the phones

The apps run the same models through ONNX Runtime: the Android library, and
the C API on iOS (`ios/Wallaby/Speech/ParadeeEngine.c`). Paradee is fetched
and checked at build time with the same pins. ONNX Runtime's telemetry, which
would report to Microsoft, is removed on both platforms. Playback is Media3 on
Android, and AVAudioEngine with a time-pitch unit for speed on iOS. See
[Mobile apps](mobile.md#playback).

## Queue, progress, and the sleep timer

- **The queue.** The listen queue (`ListenQueueItem`, `lib/listening/queue.ts`)
  holds articles and audio overviews in order, on the server, so every device
  shares it.
- **Position.** Each entry stores the paragraph listening reached
  (`listenParagraph`), and `POST /api/entries/:id/progress` moves it, so
  listening continues on another device.
- **Sleep timer.** The timer (`lib/listening/sleep-timer.ts`) runs on the
  client and fades out over the last ten seconds.
- **Daily briefing.** The scheduler (`lib/briefings.ts`) makes an audio
  overview of the day's articles and puts it first in the queue.

## Licenses

- Paradee-8M v1.3: Apache-2.0. Its license is served next to the model, at
  `/tts/paradee-8m-v1.3/LICENSE`.
- Kokoro-82M v1.1-zh and its ONNX export: Apache-2.0. Its Chinese training data
  was granted by LongMaoData, according to the model card; confirm this before
  shipping commercially.
- The Chinese front-end is a port of misaki and PaddleSpeech (Apache-2.0).
  jieba-wasm and pinyin-pro are MIT.
- The browser engine comes from huangyingting/neural-readalong (Apache-2.0).
  ONNX Runtime is MIT.
- The `phonemizer` package bundles eSpeak-NG, which is **GPL-3.0**, compiled
  to WebAssembly and sent to browsers. Anyone distributing Wallaby
  commercially should review that obligation, or replace it with a
  dictionary-based phonemizer.
