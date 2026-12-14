# Research: a natural Chinese voice (issue #17)

Status: implemented as recommended (Kokoro-82M v1.1-zh, int8, with a server-side front-end that
follows misaki); see "Implementation and measurements" at the end. Written 2026-12-14 from model
cards, repositories, and documentation linked below; the measurements were added the same day.
None were made on a phone.

## What Wallaby needs

The English natural voice (Paradee-8M, `lib/ondevice-tts`) works like this: the server (or the
browser) turns text into phoneme tokens and keeps, for every word, which tokens it became; the
device runs a small ONNX model; the model's per-token durations time each word for read-along.
A Chinese voice should keep that split:

- **Runs on the device**: well under about 100M parameters, an ONNX export, int8 or fp16
  quantization, so it can be downloaded on demand and run on a mid-range phone and in a browser
  (ONNX Runtime WASM).
- **License that allows a commercial service**: Apache-2.0 or MIT for code *and* weights, and a
  training set that does not forbid commercial use.
- **Durations**: per-token durations from the model, so each character (or word) can be timed.
- **A Chinese text front-end on the server**, where package size does not matter: word
  segmentation, polyphones (多音字: 行, 长, 还, 重, 了…), third-tone and 一/不 sandhi, numbers,
  dates, units and percentages read the Chinese way, and English words inside Chinese text.

## Candidates

| | Kokoro-82M v1.1-zh | MeloTTS Chinese (VITS) | VITS AISHELL-3 (icefall) | Matcha-TTS Baker (icefall) |
|---|---|---|---|---|
| Model | StyleTTS 2-style, 82M parameters | VITS2/Bert-VITS2 lineage | VITS, 174 speakers | Matcha-TTS (flow matching) plus a vocoder |
| Code license | Apache-2.0 | MIT | Apache-2.0 (icefall, sherpa-onnx) | Apache-2.0 (icefall, sherpa-onnx) |
| Weights and data | Apache-2.0; 100 Chinese speakers from a professional set by LongMaoData, "freely and permissively granted" | MIT on the model card; training data not named | AISHELL-3: Apache-2.0, 218 speakers, about 85 hours | Data-Baker corpus, **non-commercial use only** |
| ONNX size | fp32 339 MB, fp16 164 MB, int8 127 MB (onnx-community); sherpa-onnx multi-lang fp32 310 MB plus 26 MB voices | 163 MB (sherpa-onnx `vits-melo-tts-zh_en`), plus a Chinese BERT in the original front-end | 29 MB | 72 MB acoustic model plus a 51 MB Vocos vocoder |
| Speed (sherpa-onnx, Raspberry Pi 4, real-time factor, 1 / 4 threads) | 7.6 / 3.2 (v1.0 multi-lang, fp32): slower than real time | 6.7 / 2.5: slower than real time | 0.37 / 0.16 | 0.89 / 0.39 |
| Quality notes (from the projects' descriptions; not yet listened to for Wallaby) | 100 Chinese voices from a professional set; the card calls v1.1-zh an early release "to gather feedback", and it drops many earlier voices | One speaker, made for mixed Chinese and English | Many speakers of read Mandarin (AISHELL-3 was recorded for speech research, not for voice quality), so expect a plainer voice | One professional female voice, but the data forbids commercial use |
| Durations | Yes: `forward_with_tokens` returns `pred_dur` per phoneme token; the Python pipeline only turns it into word timestamps for English, so Wallaby would do the Chinese mapping itself, as it already does for Paradee | Present inside the model (duration predictor), but the sherpa-onnx export returns audio only; it would need re-exporting | Same as MeloTTS | Durations exist in the model; the export returns audio only |
| Per-character highlighting | Feasible: the front-end emits one syllable per character, so token ranges per character are known before synthesis | Feasible after re-export | Feasible after re-export | Not considered (license) |
| Front-end it expects | misaki `zh`: jieba segmentation and tagging, a PaddleSpeech-derived front-end (v1.1), `cn2an` for numbers; English runs go to an English G2P callback (unknown token otherwise) | jieba with POS tags, pypinyin, a tone-sandhi module, `cn2an` for numbers, English through g2p_en; BERT features from a Chinese BERT in the original | sherpa-onnx lexicon plus FST text normalization (`number.fst`, `date.fst`, `phone.fst`) | Same as AISHELL-3 |

Other models were ruled out early: CosyVoice (0.5B) and F5-TTS are far too large for a phone, and
F5-TTS weights are CC BY-NC. The Piper Chinese voices in sherpa-onnx do not state their dataset
licenses clearly enough to rely on.

## Chinese text front-end

Whatever model is chosen, the server needs a Chinese front-end like the English one in
`lib/ondevice-tts/speech-plan.ts`. In order:

1. **Normalization**: numbers (`2026年` → 二〇二六年, `3.5%` → 百分之三点五, `13:30`), dates, units,
   currencies, phone numbers. `cn2an` covers numerals; dates, ratios, and units need rules
   (sherpa-onnx ships these as FSTs). Full-width punctuation becomes pause marks.
2. **Segmentation**: jieba (MIT) with part-of-speech tags; the tags feed polyphone choices and
   sandhi.
3. **Polyphones**: pypinyin's phrase dictionary resolves most of them within words; the remaining
   single-character cases (了, 着, 得, 还, 行) need a small context model (g2pW is the usual one; check
   its license before use) or PaddleSpeech-style rules. This matters most for perceived quality.
4. **Tone sandhi**: third-tone runs, 一 and 不, and neutral tones, as in PaddleSpeech's and
   MeloTTS's `tone_sandhi`.
5. **Mixed English**: split Latin runs out and phonemize them with the existing English path
   (eSpeak-NG today), then join; misaki's own code notes this interleaving is brittle, so it
   needs tests on real articles (product names, abbreviations like "AI", "iPhone 16").
6. **Text offsets**: keep each character's UTF-16 offset through all of this, as the English plan
   does for words, so highlighting maps back onto the paragraph.

All of these are Python libraries. In Node they would have to be ported (pypinyin has JavaScript
ports; jieba has `nodejieba`, a native module) or run as a small Python sidecar. That is the main
implementation cost, larger than the model work.

## Recommendation

**Kokoro-82M v1.1-zh, int8 (127 MB), with a server-side Chinese front-end that follows misaki's
`zh` and PaddleSpeech.** It is the only candidate with permissive code, weights, *and* data, it
gives per-token durations, and its professional multi-speaker data should give a better voice than
the AISHELL-3 VITS (to be confirmed by the listening test below). Its cost is size and speed: 127 MB is a one-time,
on-demand download (never in the app package), and fp32 is slower than real time on a Raspberry
Pi 4, so before committing, measure int8 per sentence on a mid-range Android phone and in
Chrome's WASM backend. If it cannot keep up, the fallback is VITS AISHELL-3 (29 MB, fast,
Apache-2.0 data) re-exported with its duration output, accepting a plainer voice.

Before shipping, confirm the LongMaoData grant in writing (the card's wording is informal), and
run a small listening test (MOS with 5–10 native speakers on 20 news and blog sentences with
numbers and English words) against the browser's and the system's Chinese voices.

## Changes to the speech plan

The plan already names its `model`; a Chinese voice needs:

- `language` on the plan (`"en"`, `"zh"`) and `model` naming the Chinese model
  (`"kokoro-82m-v1.1-zh-int8"`), so a device loads the right file, downloaded on demand and
  checked against a published SHA-256.
- Chinese voice ids (Kokoro's `zf_*`/`zm_*` style) in the `voice` field; a voice list per model in
  `lib/ondevice-tts/voices.ts`.
- Highlight units: `words` entries stay `[start, end, first, last, punct]`, but for Chinese each
  entry is one character (or one jieba word, as a setting), with UTF-16 offsets as today.
- Token ids: Kokoro's vocabulary differs from Paradee's, so `inputs` are only valid for the named
  model (already the rule).
- Mixed-language paragraphs: English words inside a Chinese paragraph are phonemized for the
  Chinese model's English symbols, not routed to the English model, so one paragraph stays one
  model run.
- `GET /api/entries/:id/speech` picks the model from the entry's language (`zh*` → Chinese) and
  answers `422 unsupported_language` only when neither model speaks it; the plan cache key
  already includes the model.

## Implementation and measurements

Built for issue #17 (`apps/web/lib/ondevice-tts/zh/`, `speech-models.ts`, `model-store.ts`,
`kokoro.worker.ts`; `apps/mobile/shared/…/speech/Kokoro.kt`, `SpeechModelFiles.kt`,
`SpeechModels.kt`, `KokoroModel.kt`; the iOS C runner).

- **Model**: `onnx-community/Kokoro-82M-v1.1-zh-ONNX` at revision `6cc0f0d2ebe3…`,
  `onnx/model_int8.onnx`, 127,356,504 bytes, SHA-256 `58b9b997faea…7acb1`. The export already
  has a `duration` output (int64 frames per token, pads included); no graph patch is needed, and
  the frames × 600 equal the waveform's length exactly. Inputs are `input_ids` [1, n], `style`
  [1, 256], and `speed` [1]; a voice file (`voices/zf_001.bin` etc., 522,240 bytes, float32
  [510, 1, 256]) gives row n for a call of n tokens without pads. Its vocabulary has 172 symbols:
  misaki's bopomofo-like set plus IPA and misaki's English symbols, so English words phonemized
  for Paradee mostly fit.
- **Front-end**: a TypeScript port of misaki v1.1 with `jieba-wasm` and `pinyin-pro` (both MIT).
  On the test sentences in `zh.test.ts` its output equals misaki 0.9.4's exactly; jieba-wasm's
  dictionary splits a few words differently (胡同儿 → 胡同 / 儿里), and pinyin-pro misreads
  some polyphones misaki's pypinyin gets right (还钱 as hái), and the reverse. Two deliberate
  changes from cn2an: 2 before a measure word is 两, and numbers over ten digits are read digit by
  digit. Planning takes about 2 ms a paragraph (100 paragraphs of 78 characters in 186 ms).
- **Speed, int8, ONNX Runtime 1.32 CPU on the development VM (x86)**: a 30-token sentence (2.8 s
  of speech) took 5,799 ms on one thread, 3,321 ms on two, and 1,730 ms on four (0.6 × real
  time). The iOS app's C runner, compiled and run on the same machine against ONNX Runtime's
  Linux library: 17 tokens (2.0 s of speech) in 1,254 ms on four threads. The JVM test: 2.0 s in
  1.3 s and 3.3 s in 2.2 s on four threads.
- **Speed in the browser (ONNX Runtime Web 1.31, WASM, one thread, measured in Node 26)**: int8
  took 36.1 s for 2.0 s of speech and 50.0 s for 3.3 s; its dynamically quantized products are
  slow in WASM. float32 (`onnx/model.onnx`, 339 MB, SHA-256 `94b973941b18…9895ca`) took 4.9 s and
  7.8 s, so browsers fetch float32, about 2.4 × slower than real time: the reader pauses between
  paragraphs. Threads (cross-origin isolation) or WebGPU would be needed to keep up.
- **Android emulator** (x86_64, four cores, API 36, ONNX Runtime for Android 1.32): the model
  loaded in 1,255 ms and spoke 2.05 s in 4,118 ms (about 2 × slower than real time); an emulator
  says little about a phone.
- **Not yet measured**: a mid-range Android phone and an iPhone; the listening test; written
  confirmation of the LongMaoData grant.

## Sources

- Kokoro-82M v1.1-zh model card: https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh
- Kokoro ONNX exports and sizes: https://huggingface.co/onnx-community/Kokoro-82M-v1.1-zh-ONNX
- Kokoro model and pipeline source (`pred_dur`, English-only timestamps): https://github.com/hexgrad/kokoro (`kokoro/model.py`, `kokoro/pipeline.py`)
- misaki G2P, Chinese front-end: https://github.com/hexgrad/misaki (`misaki/zh.py`)
- MeloTTS: https://github.com/myshell-ai/MeloTTS (`melo/text/chinese_mix.py`), https://huggingface.co/myshell-ai/MeloTTS-Chinese
- sherpa-onnx pretrained TTS models, sizes and Raspberry Pi 4 speeds: https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/index.html (Kokoro, VITS, Matcha pages)
- AISHELL-3 corpus license: https://www.openslr.org/93/
