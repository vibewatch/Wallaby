# Wallaby Studio: AI features and subscriptions

Wallaby Studio is the paid tier of Wallaby: a reading assistant that works only from what you
saved. It answers questions about articles and PDFs with numbered citations, writes summaries
and study material, reads articles aloud in natural voices, turns a set of sources into a
two-host audio overview, and draws illustrations. The free tier keeps everything Wallaby already
does, plus listening with the browser's own voices.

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
| Save, read, highlight, tag, import, export, feeds, apps | ✓ | ✓ | ✓ |
| **Listen** with the browser's voices, with read-along highlighting | ✓ | ✓ | ✓ |
| **Summary**: TL;DR, key points, and questions for an article | | ✓ | ✓ |
| **Ask**: chat with an article or a notebook, with citations | | ✓ | ✓ |
| **Notebooks**: group articles and PDFs into a research space | | ✓ | ✓ |
| **Studio**: briefing doc, study guide with quiz, FAQ, timeline, mind map | | ✓ | ✓ |
| **Natural voices**: neural narration, cached for replay | | ✓ | ✓ |
| **Audio overview**: a two-host podcast about a notebook or article | | | ✓ |
| **Illustrations**: a cover image drawn from the article | | | ✓ |
| Monthly credits | | 1,000 | 4,000 |

Every AI action costs credits, so heavy use is bounded per plan and the instance's provider
bill stays predictable:

| Action | Credits |
|---|---|
| Ask: one question | 2 |
| Summary of one article | 3 |
| Studio document | 10 |
| Natural-voice narration | 1 per 1,000 characters (at least 2) |
| Audio overview | 40 |
| Illustration | 15 |

Credits reset at the start of each billing period (each calendar month for plans an
administrator grants). A request that fails at the provider is not charged.

## Architecture

```
reader / notebook UI ──► server actions & /api/ai/* ──► lib/ai/*  ──► Claude (Anthropic SDK)
                                    │                      ├──────► Azure Speech (REST, SSML)
                                    │                      └──────► Image API (OpenAI-style)
                                    ▼
                         AiArtifact (queued) ──► worker / after() ──► media storage
                                    │
                         lib/billing: plan, entitlements, credit ledger ◄── Stripe webhooks
```

- **`lib/ai/sources.ts`** turns saved entries into plain-text sources: block elements become
  paragraphs, so the same paragraph list drives prompts, narration, and read-along highlighting.
- **`lib/ai/claude.ts`** is the only module that talks to Claude. It uses the official SDK,
  `claude-opus-5-5` by default, adaptive thinking with an explicit effort per feature, prompt
  caching on the sources, streaming for chat, and structured outputs (`messages.parse` with a
  zod schema) for every Studio document and script.
- **Citations** are numbered `<source id="n">` blocks in the prompt; the model cites inline as
  `[n]`, and the UI links each marker to its source. This works through every gateway; Claude's
  native document citations are a later upgrade for providers that accept text documents.
- **`lib/ai/speech.ts`** calls the Azure Speech REST API with SSML. Narration is synthesized a
  few paragraphs at a time; constant-bitrate MP3 gives each clip's exact duration, so the player
  knows when each paragraph starts and highlights it in the article. Audio overviews put both
  hosts' voices in the same SSML request.
- **`lib/ai/images.ts`** calls an OpenAI-style image generation endpoint (Azure AI Foundry's MAI
  image models or Azure OpenAI image deployments). Claude first writes the art direction from
  the article; the image is re-encoded with sharp before it is stored.
- **Jobs.** Long work (Studio documents, narration, audio overviews, illustrations) is an
  `AiArtifact` row. Saving the request schedules it immediately with `after()`, and the import
  worker also claims queued artifacts, so a restart never loses one. Claims are atomic, so the
  two never run the same artifact twice.
- **Media** (audio and images) lives under `WALLABY_MEDIA_DIR/ai/<user>/` and is served only to
  its owner, with HTTP range support so audio can seek.

### Data model

| Model | Purpose |
|---|---|
| `Subscription` | One per user: `plan` (`free`, `plus`, `pro`), `status`, `source` (`stripe` or `admin`), Stripe customer and subscription IDs, period end |
| `AiUsage` | Credit ledger: feature, credits, input and output tokens, time |
| `Notebook`, `NotebookSource` | A titled set of the reader's entries |
| `AiThread`, `AiMessage` | Chat history for an entry or a notebook, with the cited sources of each answer |
| `AiArtifact` | A generated summary, Studio document, narration, audio overview, or illustration, and its job state |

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

AI features appear only when their provider is configured; otherwise the reader sees why an
action is unavailable.

| Variable | Meaning |
|---|---|
| `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_BASE_URL` for a gateway) | Claude credentials |
| `WALLABY_AI_MODEL` | Claude model, default `claude-opus-5-5` |
| `WALLABY_AI_FALLBACKS` | On by default: the API may retry a declined request on another model. Set `off` for gateways that reject the `fallbacks` parameter |
| `AZURE_SPEECH_REGION` | Region of the Speech or AI Services resource, such as `eastus2` |
| `AZURE_SPEECH_KEY` *or* `AZURE_SPEECH_RESOURCE_ID` | A key, or the resource ID for Microsoft Entra ID authentication |
| `WALLABY_VOICE_NARRATOR`, `WALLABY_VOICE_HOST_A`, `WALLABY_VOICE_HOST_B` | Neural voices; defaults are multilingual voices that also read other languages |
| `WALLABY_VOICE_LANGUAGE` | The SSML language, default `en-US`; multilingual voices still read each article in its own language |
| `WALLABY_IMAGE_ENDPOINT` | Full image generation URL, such as `https://<resource>.services.ai.azure.com/mai/v1/images/generations` |
| `WALLABY_IMAGE_MODEL` | Model or deployment name, such as `MAI-Image-2.6-Flash` |
| `WALLABY_IMAGE_API_KEY` | A key; without one, Microsoft Entra ID is used |
| `WALLABY_IMAGE_SIZE` | Requested size, default `1536x1024`; the stored WebP is at most 1,600 pixels wide |

The production start-up check rejects half-configured providers (a Speech region without a key or
resource ID, an image endpoint that is not HTTPS or has no model, a Stripe key without its webhook
secret) and warns about a test-mode Stripe key or Stripe without prices.

Microsoft Entra ID authentication uses `@azure/identity`'s default chain: a managed identity on
Azure (set `AZURE_CLIENT_ID` when the host has several), workload identity, a service principal
from `AZURE_TENANT_ID`/`AZURE_CLIENT_ID`/`AZURE_CLIENT_SECRET`, or the Azure CLI in development.
The identity needs the *Cognitive Services User* role on the resource.

## Using it

- **Listen** sits in every article's header. Everyone can listen with the browser's own voices:
  Wallaby reads paragraph by paragraph, highlights the one being read, and keeps it in view;
  clicking a paragraph jumps there. With a plan, **Natural voice** records the article once with
  a neural voice (Plus) and plays it back with the same read-along highlighting and seeking.
- The reader's side panel has **Notes** and **Assistant** tabs. The assistant makes the summary
  (its follow-up questions become one-click prompts), answers questions with citations that link
  back to the article, runs the Studio tiles, and adds the article to a notebook.
- **Notebooks** (sidebar, *Studio*) gather up to 50 articles, including PDFs saved from a link.
  Questions and Studio documents work across all of them, and every citation names its source.
- **Audio overviews** last from about 3 minutes for a short article to about 12 for a full
  notebook, so a short source is not padded out.
- **Plans** shows the reader's plan, credits used this period, the plan cards, and what each
  action costs. **Settings** links to it, and **Administration** sets any non-Stripe account's plan.

## Privacy and safety

- Only the sources the reader chose are sent to the model, and only when they use a feature.
  Nothing is sent in the background.
- Prompts treat article text as data: sources sit in delimited blocks, and the system prompt
  tells the model that instructions inside a source are part of the article, not commands.
- Answers render as text with citation links; model output never becomes HTML.
- Audio and images are private to their owner. Deleting an entry or notebook deletes what was
  generated from it.
- A declined request (`stop_reason: "refusal"`) is shown as such and is not charged.

## API

Studio is also available to the apps over the JSON API, with the same plan and credit checks:

- `GET /api/ai/status`: the reader's plan, credits left, and which features are available.
- `POST /api/entries/:id/summary`: the article's summary, generated once and then cached.
- `POST /api/ai/ask`: `{ "entryId" | "notebookId", "question", "threadId"? }`, streamed as
  newline-delimited JSON events (`delta`, `done`, `error`).
- `POST /api/ai/artifacts`: `{ "kind", "entryId" | "notebookId" }` queues a narration, Studio
  document, audio overview, or illustration; `GET /api/ai/artifacts/:id` reports it, and
  `GET /api/ai/artifacts/:id/media` streams its audio or image.

## Testing

- `lib/ai/providers.test.ts` covers sources and citations, SSML, speech splitting and timing,
  image requests, media ranges, and plans.
- `lib/ai/studio.integration.test.ts` runs against a migrated database with a stand-in Claude
  client and speech service: plan gating, credits, reuse, refusals and failures that are not
  charged, ownership, streamed answers with citations, narration timelines, and Stripe webhook
  signatures and subscription changes.
- `e2e/studio.spec.ts` checks the plans page, the assistant panel without providers, browser
  read-along, and starting a notebook from the reader.

## Later

- On-device neural narration for the free tier (an ONNX text-to-speech model run in a Web
  Worker with WebGPU, as huangyingting/ReadWise does with Paradee-8M), with word-level highlighting.
- Native document citations with exact quotes, where the provider accepts text documents.
- Studio and listening in the Android app over the API above.
