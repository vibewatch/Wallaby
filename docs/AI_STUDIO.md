# Wallaby Studio: AI features and subscriptions

Wallaby Studio is the paid tier of Wallaby: a reading assistant that works only from what you
saved. It answers questions about articles and PDFs with numbered citations, writes summaries
and study material, reads articles aloud in a natural voice, turns a set of sources into a
two-host audio overview, and draws illustrations. The free tier keeps everything Wallaby already
does, plus listening with the browser's own voices.

Studio is split in two:

- **Server-side AI capabilities**, which cost money per use: summaries, questions, Studio
  documents, audio overview scripts, and illustrations. The server owns the provider
  credentials and picks the provider from its environment (Anthropic, Azure OpenAI, OpenAI, or
  any OpenAI-compatible server), so web, extension, and Android clients all use the same
  `/api/ai/*` endpoints whichever model is behind them. These are what plans and credits meter.
- **On-device voice**, which costs nothing to run: neural text-to-speech that runs in the
  reader's browser or phone, reads articles with word-by-word (for Chinese, character-by-character)
  highlighting, and performs audio overview scripts with two voices. English uses an
  8M-parameter model (Paradee-8M); Chinese uses Kokoro-82M v1.1-zh, downloaded on first use. Nothing
  an article says leaves the reader's own Wallaby instance and device to be spoken.

This document is both the design and the operator's guide.

## Why these features

Read-later tools that readers pay for in 2026 converge on the same few jobs:

| Product | What readers pay for |
|---|---|
| Google NotebookLM | Notebooks of sources; grounded chat with citations; *Studio* outputs: audio overviews, video overviews, mind maps, study guides, briefing docs |
| Readwise Reader | *Ghostreader*: summarize, explain, ask the document; text-to-speech |
| Matter, ElevenReader, txtpod | Natural-voice listening and podcast-style episodes made from articles and PDFs |
| Recall | An AI knowledge base over saved articles, videos, and PDFs, with summaries |

Wallaby already owns the hard part, a clean readable copy of every article and PDF, so the
assistant can ground every answer in the reader's own library instead of the open web.

## Plans

| | Free | Plus | Pro |
|---|---|---|---|
| Save, read, highlight, tag, import, export, apps | ✓ | ✓ | ✓ |
| **PDF upload** (with size and count limits), **RSS feeds**, **newsletters** | ✓ | ✓ | ✓ |
| **Listen** with the browser's or system voices, with read-along highlighting | ✓ | ✓ | ✓ |
| **Listening habits**: play queue, resume, sleep timer, offline, background playback | ✓ | ✓ | ✓ |
| **Summary**: TL;DR, key points, and questions for an article | | ✓ | ✓ |
| **Ask**: chat with an article or a notebook, with citations | | ✓ | ✓ |
| **Ask my library**: questions across the whole library or a tag, citing article and paragraph | | ✓ | ✓ |
| **Parallel translation**: an article translated paragraph by paragraph, under the original | | ✓ | ✓ |
| **Notebooks**: group articles and PDFs into a research space | | ✓ | ✓ |
| **Studio**: briefing doc, study guide with quiz, FAQ, timeline, mind map | | ✓ | ✓ |
| **Natural voice (English and Chinese)**: a neural voice on your device, word-by-word read-along | | ✓ | ✓ |
| **Audio overview**: a two-host podcast about a notebook or article | | | ✓ |
| **Daily briefing**: a short episode about what you saved, every morning | | | ✓ |
| **Illustrations**: a cover image drawn from the article | | | ✓ |
| Monthly credits | | 1,000 | 4,000 |

The line follows one principle (issue #24): the free plan keeps the daily habit (saving, reading,
listening) and has no per-use cost to the instance; the paid plans save time with the provider,
which costs money per use. The natural voice (English and Chinese, one `narration` feature) also
runs on the device and costs nothing per use, but stays a Plus perk as a clear reason to upgrade.

Every server-side AI action costs credits, so heavy use is bounded per plan and the instance's
provider bill stays predictable:

| Action | Credits |
|---|---|
| Ask: one question about an article or a notebook | 2 |
| Ask my library: one question (retrieval uses the database's full-text index, not the provider) | 2 |
| Summary of one article | 3 |
| Parallel translation of one article: 2 per 5,000 characters of text, at least 2; reopening it is free | 2 per 5,000 characters |
| Studio document | 10 |
| Natural voice | 0: it runs on the reader's device |
| Audio overview (the script; the voices run on the device) | 20 |
| Daily briefing (one episode, made like an audio overview) | 20 |
| Illustration | 15 |

The feature keys in `lib/billing/plans.ts` are `summary`, `ask`, `library_ask`, `studio`,
`translation`, `narration`, `audio_overview`, `briefing`, and `illustration`; each is checked with
`assertEntitled` before it runs and charged with `chargeCredits` after it succeeds.

Credits reset at the start of each billing period (each calendar month for plans an
administrator grants). A request that fails at the provider is not charged. The natural voice
costs the instance nothing, so it is a plan perk rather than metered; making it free for every
reader is a one-line change in `lib/billing/plans.ts`.

## Architecture

```
reader / notebook UI ──► server actions & /api/ai/* ──► lib/ai/llm.ts ──► Anthropic │ Azure OpenAI │ OpenAI(-compatible)
        │                           │                └─► lib/ai/images.ts ──► Azure MAI │ Azure OpenAI │ OpenAI images
        │                           ▼
        │                AiArtifact (queued) ──► worker / after() ──► media storage (illustrations)
        │                           │
        │                lib/billing: plan, entitlements, credit ledger ◄── Stripe webhooks
        ▼
 lib/ondevice-tts (Web Worker) ──► Paradee-8M on ONNX Runtime WASM, files served from /tts/
                              └──► Kokoro v1.1-zh (Chinese), server plans + /api/speech-models/
```

- **`lib/ai/sources.ts`** turns saved entries into plain-text sources: block elements become
  paragraphs, numbered as `<source id="n">` blocks.
- **`lib/ai/llm.ts`** is Wallaby's AI text service: `streamAnswer` for chat and
  `generateStructured` for documents (a zod schema in, a typed object out). It picks a provider
  from the environment and every feature goes through it, so changing models is configuration:
  - `lib/ai/providers/anthropic.ts` uses the official Anthropic SDK: `claude-opus-5-5` by
    default, an explicit effort per feature, prompt caching on the sources, streaming for chat,
    and structured outputs (`messages.parse` with a zod schema).
  - `lib/ai/providers/openai.ts` uses the official OpenAI SDK's Chat Completions API, which also
    serves Azure OpenAI through its `/openai/v1/` endpoint (with a key, or a Microsoft Entra ID
    token) and OpenAI-compatible servers such as vLLM, Ollama, or LiteLLM. Documents use strict
    JSON-schema structured outputs generated from the same zod schemas; refusals and Azure
    content-filter results are reported as declined, not charged.
- **Citations** are numbered `<source id="n">` blocks in the prompt; the model cites inline as
  `[n]`, and the UI links each marker to its source. This works with every provider.
- **Ask my library** (`lib/ai/library.ts`) retrieves before it answers; see below.
- **Translations** (`lib/ai/translation.ts`) are an `AiArtifact` of kind `translation`; see below.
- **`lib/ai/images.ts`** calls an OpenAI-style image generation endpoint (Azure AI Foundry's MAI
  image models, an Azure OpenAI image deployment, or OpenAI). The text provider first writes the
  art direction from the article; the image is re-encoded with sharp before it is stored.
- **`lib/ondevice-tts/`** is the on-device voice, ported from ReadWise's English Paradee engine
  (itself from huangyingting/neural-readalong, Apache-2.0). A Web Worker loads Paradee-8M v1.3
  (int8, 8.5 MB, Apache-2.0) on ONNX Runtime's WASM backend, converts text to phonemes with
  eSpeak-NG compiled to WebAssembly, synthesizes sentence-sized chunks, and reads each word's
  timing from the model's duration output. `queue.ts` renders one paragraph (or podcast turn)
  ahead of the one playing. The model is cached in the browser after the first download.
- **`lib/ondevice-tts/zh/`** is the Chinese voice's text front-end on the server, a TypeScript
  port of misaki's v1.1 Chinese G2P (Apache-2.0, from PaddleSpeech): jieba (`jieba-wasm`, MIT)
  segments and tags, pinyin-pro (MIT) reads each character in context, the 不/一, neutral-tone,
  and third-tone sandhi rules and erhua follow misaki, numbers are spelled out (年份 digit by
  digit, 两 before measure words, 百分之, 点), and Latin words go through the English phonemizer.
  Each syllable becomes misaki's bopomofo-like symbols with a tone digit, and every character
  keeps the tokens it is spoken in (`zh/plan.ts`), so devices light up one character at a time
  from Kokoro's per-token `duration` output. `speech-models.ts` pins every model file to a
  Hugging Face revision and SHA-256 in one place; `model-store.ts` fetches each file once,
  checks it, and serves it from `WALLABY_SPEECH_MODEL_DIR`. In the browser, `kokoro.worker.ts`
  runs the plans on ONNX Runtime WASM with the float32 graph (see the speeds below), and the
  apps run the int8 graph with ONNX Runtime's CPU provider.
- **Jobs.** Long server work (Studio documents, audio overview scripts, illustrations) is an
  `AiArtifact` row. Saving the request schedules it immediately with `after()`, and the import
  worker also claims queued artifacts, so a restart never loses one. Claims are atomic, so the
  two never run the same artifact twice.
- **Media** (illustrations) lives under `WALLABY_MEDIA_DIR/ai/<user>/` and is served only to
  its owner.

### Data model

| Model | Purpose |
|---|---|
| `Subscription` | One per user: `plan` (`free`, `plus`, `pro`), `status`, `source` (`stripe` or `admin`), Stripe customer and subscription IDs, period end |
| `AiUsage` | Credit ledger: feature, credits, input and output tokens, time |
| `Notebook`, `NotebookSource` | A titled set of the reader's entries |
| `AiThread`, `AiMessage` | Chat history for an entry, a notebook, or the library (per `libraryTag`), with the cited sources of each answer |
| `AiArtifact` | A generated summary, Studio document, audio overview script, illustration, or translation (with its `language`), and its job state |
| `UserPreference.translationLanguage` | The reader's chosen translation language; unset follows the interface language |

## Billing

Stripe handles payment: Checkout starts a subscription, the Customer Portal changes or cancels
it, and a signed webhook (`/api/billing/webhook`) is the only thing that changes a paid plan.
Without Stripe configured, billing pages explain that plans are granted by the administrator,
and **Administration** can set any account's plan; this is how a self-hosted instance turns on
Studio for its own readers.

| Variable | Meaning |
|---|---|
| `STRIPE_SECRET_KEY` | Secret API key |
| `STRIPE_WEBHOOK_SECRET` | Signing secret of the webhook endpoint `https://<host>/api/billing/webhook` (events: `checkout.session.completed`, `customer.subscription.created`, `.updated`, `.deleted`) |
| `STRIPE_PRICE_PLUS`, `STRIPE_PRICE_PRO` | Recurring price IDs for each plan |

## AI providers

Features appear only when their provider is configured; otherwise the reader sees why an action
is unavailable. **Administration** shows which text and image provider and model are in use.

### Text (summaries, questions, Studio documents, audio overview scripts)

`WALLABY_AI_PROVIDER` chooses one; unset, the first provider with credentials is used, in the
order below.

| Provider | Variables |
|---|---|
| `anthropic` | `ANTHROPIC_API_KEY`, or `ANTHROPIC_AUTH_TOKEN` with `ANTHROPIC_BASE_URL` for a gateway. `WALLABY_AI_MODEL` defaults to `claude-opus-5-5`. `WALLABY_AI_FALLBACKS=off` for gateways that reject the server-side fallback parameter |
| `azure-openai` | `AZURE_OPENAI_ENDPOINT` (such as `https://<resource>.openai.azure.com`, or a Foundry resource's `https://<resource>.services.ai.azure.com`), `AZURE_OPENAI_DEPLOYMENT` (the deployment name), and `AZURE_OPENAI_API_KEY`; without a key, Microsoft Entra ID is used |
| `openai` | `OPENAI_API_KEY` and `WALLABY_AI_MODEL`; `OPENAI_BASE_URL` points it at any OpenAI-compatible server instead |

`WALLABY_AI_REASONING=on` sends each feature's effort as `reasoning_effort`, for OpenAI reasoning
models; leave it off for models that reject the parameter. The model needs structured outputs
(JSON schema) for Studio documents.

### Images

| Variable | Meaning |
|---|---|
| `WALLABY_IMAGE_ENDPOINT` | Full image generation URL: `https://<resource>.services.ai.azure.com/mai/v1/images/generations` (MAI), an Azure OpenAI deployment's `…/images/generations`, or `https://api.openai.com/v1/images/generations` |
| `WALLABY_IMAGE_MODEL` | Model or deployment name, such as `MAI-Image-2.6-Flash` |
| `WALLABY_IMAGE_API_KEY` | A key (sent as `api-key` to Azure, as a bearer token elsewhere); without one, Microsoft Entra ID is used |
| `WALLABY_IMAGE_SIZE` | Requested size, default `1536x1024`; the stored WebP is at most 1,600 pixels wide |

### On-device voice

There is nothing to configure. `npm run build` (and `npm run dev`) runs
`scripts/fetch-tts-assets.mjs`, which puts the model, pinned to one Hugging Face revision and
checked by SHA-256, into `public/tts/`; the build emits ONNX Runtime's WASM binary as a static
asset. Wallaby serves both itself, so browsers never contact a third party. A build without network access still succeeds
and the reader offers only the browser's voices; set `WALLABY_TTS_ASSETS=required` to make a
missing model fail the build, or `WALLABY_TTS_MODEL_BASE_URL` to download from a mirror.

The voice reads English (two American and two British voices) and Chinese (three female and three
male Mandarin voices). Articles in other languages use the browser's voices.

#### The Chinese voice

Chinese is read by Kokoro-82M v1.1-zh, which is too large to ship with every client. The server
fetches its files on first use from a pinned Hugging Face revision into `WALLABY_SPEECH_MODEL_DIR`
(default `storage/speech-models`; the Docker image uses `/app/storage/speech-models`), checks their
SHA-256, and serves them at `/api/speech-models/…`; set `WALLABY_SPEECH_MODEL_MIRROR` to fetch
from a mirror (Hugging Face is not reachable from mainland China), or put the files there by hand
under the names in `lib/ondevice-tts/speech-models.ts`. Phones fetch the int8 graph (127 MB) and a
voice (510 KB), browsers the float32 graph (339 MB); each checks the hash again and keeps the file.

Measured with the int8 graph on the development VM's x86 CPU (ONNX Runtime 1.32): a 30-token
sentence (2.8 s of speech) took 5.8 s on one thread, 3.3 s on two, and 1.7 s on four (about
0.6 × real time); through the iOS app's C runner on four threads, 2.0 s of speech took 1.25 s;
the JVM test (`KokoroModelTest`, four threads) spoke 2.0 s in 1.3 s and 3.3 s in 2.2 s. In
ONNX Runtime Web's single-threaded WASM (measured in Node 26), int8 took 36 s for 2.0 s of speech
and float32 4.9 s, which is why browsers use float32; even so the browser is about 2.4 × slower
than real time, so it pauses between paragraphs while the next one is made. On the Android
emulator (x86_64, four cores, API 36) the app's ONNX Runtime loaded the model in 1.3 s and spoke
2.0 s in 4.1 s; real phones have not been measured yet. Planning Chinese on the server takes about 2 ms a paragraph. Pages allow `'wasm-unsafe-eval'` in their content security policy so the
worker can compile WebAssembly; this does not allow `eval()`.

#### On Android and iOS

The apps run the same model with ONNX Runtime (for Android; on iOS through its C API) (bundled in the app, fetched
and checked at build time by the same pins). It has no eSpeak-NG, so the server phonemizes for it:
`GET /api/entries/:id/speech` returns, for each paragraph, the model's input tokens and which
tokens each word is spoken in. The phone runs the model, plays the audio, and times each word from
the duration frames the model returns, so it highlights words exactly as the web reader does. The
server makes no audio, and the article text goes nowhere but the reader's own instance. The app
removes ONNX Runtime's telemetry, which would otherwise report to Microsoft. For a Chinese
article the plan names the Chinese model's files; the app downloads them from the instance once,
keeps them only when the SHA-256 matches, and speaks with them the same way, one character at a time.

### Checks and identity

The production start-up check rejects half-configured providers (a chosen provider missing its
settings, an Azure OpenAI or image endpoint that is not HTTPS, an image endpoint without a model,
a Stripe key without its webhook secret), and warns about a test-mode Stripe key, Stripe without
prices, and Studio settings without a text provider.

Microsoft Entra ID authentication uses `@azure/identity`'s default chain: a managed identity on
Azure (set `AZURE_CLIENT_ID` when the host has several), workload identity, a service principal
from `AZURE_TENANT_ID`/`AZURE_CLIENT_ID`/`AZURE_CLIENT_SECRET`, or the Azure CLI in development.
The identity needs the *Cognitive Services OpenAI User* role (Azure OpenAI) or *Cognitive Services
User* role (MAI images) on the resource.

## Using it

- **Listen** sits in every article's header. Everyone can listen with the browser's own voices:
  Wallaby reads paragraph by paragraph, highlights the one being read, and keeps it in view;
  clicking a paragraph jumps there. With Plus, **Natural voice** reads with the on-device model
  and also marks each word as it is spoken. The first use downloads the voice once (about 25 MB);
  the voice, speed, and mode are remembered in the browser. A Chinese article is read by the
  Chinese voice, which lights up each character; its first use downloads 340 MB in the browser
  (the float32 model) or 128 MB on a phone (int8), once, from the instance.
- Listening keeps going while the reader moves around the library: away from the article the bar
  becomes a mini player, and the browser's lock screen and headphone buttons play, pause, and
  skip paragraphs (Media Session). The position is saved, so the reader offers **Continue from
  paragraph N** on any device. A **sleep timer** stops after 15–60 minutes (fading out over
  the last ten seconds), at the end of the paragraph, or at the end of the article.
- **Add to queue** on article cards and in the reader builds the **Listen queue** (sidebar):
  reorder it, remove or clear items, and press Start; each article is followed by the next, and
  finished ones leave the queue (and are archived, if Settings says so).
- The **daily briefing** (Settings → Listening, with Pro) makes an audio overview of the day's
  new articles at a set local time and puts it first in the queue; the library shows
  **Today's briefing**. Its notebook is removed after a week.
- The reader's side panel has **Notes** and **Assistant** tabs. The assistant makes the summary
  (its follow-up questions become one-click prompts), answers questions with citations that link
  back to the article, runs the Studio tiles, and adds the article to a notebook.
- **Notebooks** (sidebar, *Studio*) gather up to 50 articles, including PDFs saved from a link
  or uploaded. Questions and Studio documents work across all of them, and every citation names
  its source. Every block of a PDF records the page it starts on (`data-page`);
  `paragraphPages`/`citationPage` in `lib/ai/sources.ts` map a cited paragraph to its page, and a
  citation that carries `page` shows it ("1 p. 4").
- **Audio overviews** last from about 3 minutes for a short article to about 12 for a full
  notebook. The server writes the script; the player voices the host and guest on the device,
  a turn ahead of playback, highlights the turn being spoken, jumps to any turn, and can save
  the whole episode as a WAV file.
- **Plans** shows the reader's plan, credits used this period, the plan cards, and what each
  action costs. **Settings** links to it, and **Administration** sets any non-Stripe account's plan.

## Privacy and safety

- Only the sources the reader chose are sent to the text provider, and only when they use a
  server-side feature. Nothing is sent in the background, and listening sends nothing anywhere.
- Prompts treat article text as data: sources sit in delimited blocks, and the system prompt
  tells the model that instructions inside a source are part of the article, not commands.
- Answers render as text with citation links; model output never becomes HTML.
- Illustrations are private to their owner. Deleting an entry or notebook deletes what was
  generated from it.
- A declined request (a refusal, or a provider's content filter) is shown as such and is not
  charged.

## Licenses

- Paradee-8M v1.3: Apache-2.0 (its license is served next to the model, at `/tts/paradee-8m-v1.3/LICENSE`).
- Kokoro-82M v1.1-zh and its ONNX export (onnx-community): Apache-2.0. Its Chinese training data
  was granted by LongMaoData for this use, per the model card; confirm before shipping.
- The Chinese front-end: a port of misaki and PaddleSpeech (Apache-2.0); jieba-wasm and
  pinyin-pro: MIT.
- The on-device engine code: Apache-2.0, from huangyingting/neural-readalong by way of ReadWise.
- ONNX Runtime Web: MIT.
- The `phonemizer` package is published as Apache-2.0 but bundles eSpeak-NG, which is GPL-3.0,
  compiled to WebAssembly and sent to browsers as part of the voice. Operators distributing
  Wallaby commercially should review that obligation, or replace it with a dictionary-based
  phonemizer.

## Ask my library

A question about the whole library (or one tag, or articles saved since a date) cannot send every
article to the model, so it is answered in two steps, without embeddings:

1. **Retrieve.** The question's words (lowercased, without stop words, lightly stemmed; Chinese,
   Japanese, and Korean runs as overlapping two-character pieces) go to the existing full-text
   index (`lib/search.ts`: SQLite FTS5 or PostgreSQL `tsvector`) as an any-word query, which
   proposes up to 60 articles in scope. Those articles are split on the fly with
   `articleParagraphs` (the same paragraphs the reader, the voice, and translations use), and the
   paragraphs are ranked with BM25 plus a small boost for words in the article's title.
   Paragraphs beside a match, or in an article whose title matches, follow at a fraction of
   their neighbour's score, because the answer often does not repeat the question's words. At
   most 8 paragraphs come from one article and 40 are kept. No paragraph table is needed: the
   index narrows the work to a few dozen articles. An `EntryParagraph` table (or pgvector
   embeddings) is the next step if large libraries need it.
2. **Answer.** Each kept paragraph becomes one numbered source (with its article's title), and the
   usual ask pipeline answers with `[n]` citations. Each citation carries `entryId`, `title`, and
   `paragraph` (the 0-based `articleParagraphs` index), and the web links to
   `/entries/<id>#paragraph-<index>`, which scrolls to and marks that paragraph.

When retrieval finds nothing, the answer says so plainly without calling the model and is not
charged. Library conversations are `AiThread`s with no entry or notebook, one per tag
(`libraryTag`). Entry points: **Ask my library** in the library's search box (it carries the
search words and the current tag) and in the sidebar, at `/entries/ask`.

### Retrieval evaluation

`lib/ai/library-evaluation.ts` holds a small corpus (24 articles on distinct subjects plus 76
filler articles, 100 in all) and 20 questions, each with the paragraphs that answer it; several
questions need two articles, one is limited to a tag, and many are phrased without the answer's
words. `npm run eval:library -w @wallaby/web` builds the library in a throwaway SQLite database and
measures retrieval only (no model is called). Results on 2026-12-14:

| Paragraphs retrieved (k) | Paragraph recall | Questions with a hit | Article recall |
|---|---|---|---|
| 5 | 84% | 95% | 100% |
| 10 | 97% | 100% | 100% |
| 20 | 100% | 100% | 100% |
| 40 (used) | 100% | 100% | 100% |

Before neighbouring and title paragraphs were scored, recall at 40 was 74% of paragraphs and 80%
of questions: lexical retrieval misses an answer that shares no words with the question. The set
is small and was written alongside the retriever, so treat these numbers as a regression check,
not a quality estimate for real libraries. `lib/ai/library.integration.test.ts` runs the same set
and fails if recall drops below 90% of paragraphs or any question gets no hit.

## Parallel translation

A translation is an `AiArtifact` of kind `translation` for one entry and target `language` (a BCP
47 tag, kept in its own column), whose `content` is `{ "language", "paragraphs": string[] }`
aligned 1:1 with `articleParagraphs`. It is made once per entry and language and then reused for
free. Paragraphs go to the model in batches of about 8,000 characters with structured output
(`{ paragraphs: string[] }`); a batch that comes back with the wrong number of paragraphs is asked
again once, and a second mismatch fails the job without charging. It costs 2 credits per 5,000
characters of article text (at least 2), charged when it completes; the reader shows the estimate
on the **Translate** button.

The target language is the reader's `translationLanguage` preference (Settings, or
`PATCH /api/preferences`); until they choose one it follows their interface language, or Chinese
(`zh-CN`) when that is English. In the reader, **Parallel** shows each translated paragraph under
its original. The translation is drawn by CSS from a `data-translation` attribute, so the article
text, highlights, and read-aloud offsets are untouched, and the paragraph being read aloud is
highlighted together with its translation.

## API

Studio is available to every client over the JSON API, with the same plan and credit checks:

- `GET /api/ai/status`: the reader's plan, credits left, and, per feature, whether it is
  included, available, and what it costs.
- `POST /api/entries/:id/summary`: the article's summary, generated once and then cached.
- `POST /api/ai/ask`: `{ "entryId" | "notebookId" | "library": { "tag"?, "since"? }, "question",
  "threadId"? }`, streamed as newline-delimited JSON events (`delta`, `done`, `error`).
  `GET /api/ai/ask?entryId=…|notebookId=…|library=1[&tag=…]` returns the conversation and
  `DELETE` with the same query clears it.
- `POST /api/ai/artifacts`: `{ "kind", "entryId" | "notebookId", "language"? }` queues a Studio
  document, audio overview script, illustration, or (for one entry) a translation;
  `GET /api/ai/artifacts/:id` reports it (an audio
  overview's `content.segments` are the turns to voice), and `GET /api/ai/artifacts/:id/media`
  serves an illustration.
- The English voice model files are static: `/tts/paradee-8m-v1.3/config.json` and `…/paradee_int8.onnx`.
  The Chinese voice's files are served from `GET /api/speech-models/kokoro-82m-v1.1-zh-int8/…`
  (see [API](API.md#get-apispeech-modelsmodelfile)).
- `GET /api/entries/:id/speech?voice=af_heart,zf_001&from=0&count=4` (or `all=1`): speech plans for
  apps that run the voice themselves, cached and tagged with an ETag (see
  [API](API.md#get-apientriesidspeech)), and `GET /api/ai/artifacts/:id/speech` for an audio
  overview's turns. Free with the plans that include the natural voice.
- The listen queue, shared preferences, and the daily briefing: see [API](API.md#listen-queue).

## Testing

- `scripts/prompt-evaluation/evaluate.ts` checks the prompts themselves with the configured
  provider (billed): every feature runs on the purpose-written articles in `fixtures.ts` (figures,
  dates, an opinion, Chinese, an instruction planted in an article, a two-paragraph item) through
  the production prompt code. Automatic checks catch citations, counts, chronology, markup in
  scripts read aloud, source markers in summaries, and obeyed planted instructions, and the
  model grades each output against criteria for its task. `--only summary,podcast,…` runs some
  tasks, `--label` names the result in `.tmp/prompt-evaluation/`, and `WALLABY_EVAL_BUDGET`
  (default $1.50) stops a run before it costs more. Run it after changing `lib/ai/prompts.ts`
  or the model. With `gpt-6-luna` on Azure (December 2026) every task scored 4.5–5 of 5;
  reasoning effort (`WALLABY_AI_REASONING=on`) did not improve the results, so it stays off.
- `lib/ai/text-providers.test.ts` covers provider selection, Azure OpenAI and OpenAI-compatible
  client settings, streaming, structured outputs, refusals, content filtering, and error
  messages, against stand-in clients.
- `lib/ai/providers.test.ts` covers sources and citations, image requests and authorization,
  media ranges, and plans.
- `lib/ai/studio.integration.test.ts` runs against a migrated database with a stand-in Claude
  client: plan gating, credits, reuse, refusals and failures that are not charged, ownership,
  streamed answers with citations, script-only audio overviews, the plan table's features and
  prices, and Stripe webhook signatures and subscription changes.
- `lib/ai/library.integration.test.ts` asks a 100-article library: retrieval recall on the
  evaluation set, tag and date filters, citation mapping to entry and paragraph, nothing found
  without a model call or charge, thread continuation, and `GET`/`POST`/`DELETE /api/ai/ask`.
- `lib/ai/translation.integration.test.ts` covers translations (paragraph count checks with one
  retry, the cache per entry and language, billing by length, the default language),
  `/api/preferences`, and `GET /api/ai/status`.
- `lib/ondevice-tts/*.test.ts` covers text normalization, chunking, phonemes, word alignment,
  and synthesizes speech with the real model on ONNX Runtime in Node.
- `lib/ondevice-tts/speech-plan.test.ts` checks that a speech plan gives the model the browser's
  inputs and times every word the same way, for American and British voices.
- `lib/ondevice-tts/zh/zh.test.ts` checks the Chinese front-end against misaki's own output
  (golden token strings), polyphones, 一/不, third-tone and neutral-tone sandhi, erhua, numbers,
  and each character's tokens in a plan; `model-store.test.ts` covers the pinned files, the
  download check, and the mirror; `kokoro-client.test.ts` times characters from durations.
- `KokoroModelTest` (JVM) runs the real Chinese model on a server-made plan and checks each
  token's duration and each character's time; it is skipped unless `WALLABY_KOKORO_DIR` names a
  directory with `model_int8.onnx` and `zf_001.bin`. `ChineseVoiceTest` does the same on an
  Android device when the two files are pushed to the app's external files (`kokoro/`).
- The mobile apps' shared Kotlin tests (`apps/mobile/shared/src/commonTest/.../speech/`) check
  word timing against `SpeechFixtureData.kt` (written by `npm run tts:mobile-fixture -w @wallaby/web`
  from the server's plan and the browser's model run) on the JVM and on iOS, and run the real model
  on the JVM build of ONNX Runtime; `VoiceModelTest` runs it on an Android device or emulator
  (`./gradlew :android:connectedDebugAndroidTest`).
- `e2e/studio.spec.ts` checks the plans page, the assistant panel without providers, browser
  read-along, starting a notebook from the reader, and the natural voice in Chromium: the real
  model loads from Wallaby, speaks, highlights each word, moves to the next paragraph, and no
  other host is contacted.

## Later

- Native document citations with exact quotes, where the provider accepts text documents.
- Studio documents and audio overviews in the Android app over the API above.
- A dictionary-based phonemizer, to drop the GPL eSpeak-NG dependency.
