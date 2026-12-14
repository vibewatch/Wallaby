# Studio

Studio is Wallaby's AI layer: summaries, questions with citations, library
questions, parallel translations, notebooks, Studio documents, audio overview
scripts, daily briefings, and illustrations. The server owns the provider
credentials, so every client uses the same `/api/ai/*` endpoints whichever
model is behind them. What readers see is in the [Studio guide](../user-guide/studio.md),
and how to configure providers and Stripe is in
[AI and billing](../operations/ai-and-billing.md).

```
reader / notebook UI ──► server actions & /api/ai/* ──► lib/ai/llm.ts ──► Anthropic │ Azure OpenAI │ OpenAI(-compatible)
        │                           │                └─► lib/ai/images.ts ──► Azure MAI │ Azure OpenAI │ OpenAI images
        │                           ▼
        │                AiArtifact (queued) ──► worker / after() ──► media storage (illustrations)
        │                           │
        │                lib/billing: plan, entitlements, credit ledger ◄── Stripe webhooks
        ▼
 on-device voice (see Listening) speaks audio overviews and briefings
```

## Components

- **Sources.** `lib/ai/sources.ts` turns saved entries into plain-text
  sources. Block elements become paragraphs (`articleParagraphs`, the same split
  the reader, the voice, highlights, and translations use), numbered as
  `<source id="n">` blocks. PDF blocks keep their page, so a citation can show
  "p. 4".
- **The text service.** `lib/ai/llm.ts` has two entry points: `streamAnswer`
  for chat, and `generateStructured` for documents (a zod schema in, a typed
  object out). It picks one provider from the environment, and every feature
  goes through it:
  - `providers/anthropic.ts` uses the Anthropic SDK, with prompt caching on
    the sources, streaming, and structured outputs.
  - `providers/openai.ts` uses the OpenAI SDK's Chat Completions API. That also
    covers Azure OpenAI and Azure AI Foundry, signed in with a key or Microsoft
    Entra ID (`lib/ai/azure-auth.ts`), and OpenAI-compatible servers.
    Documents use strict JSON-schema outputs from the same zod schemas.
- **Prompts.** `lib/ai/prompts.ts` holds every prompt.
  - Sources sit in delimited blocks, and the system prompt says that
    instructions inside a source belong to the article and are not commands.
  - Answers stay in the sources' language unless the reader asks in another.
  - Answers cite `[n]`, and the UI links each marker to its source.
- **Ask my library** (`lib/ai/library.ts`) retrieves before it answers; see
  [below](#library-retrieval).
- **Translations** (`lib/ai/translation.ts`) are `AiArtifact`s of kind
  `translation`, one per entry and target language. Their content is
  `{ language, paragraphs[] }`, aligned one-to-one with `articleParagraphs`.
  - Paragraphs go to the model in batches of about 8,000 characters.
  - A batch that comes back with the wrong count is asked again once, then
    fails without a charge.
  - The reader draws each translation from a `data-translation` attribute, so
    the article text, highlights, and read-aloud offsets are untouched.
- **Illustrations.** `lib/ai/images.ts` has the text model write the art
  direction, calls an OpenAI-style image endpoint, and re-encodes the result
  with sharp. Files are stored under `WALLABY_MEDIA_DIR/ai/<user>/` and served
  only to their owner.
- **Jobs.** Long work (Studio documents, audio overview scripts, illustrations,
  translations, briefings) is an `AiArtifact` row. Saving the request
  schedules it with `after()`, and the worker also claims queued artifacts, so
  a restart never loses one. Claims are atomic.
- **Audio overviews** are scripts of turns. Clients voice them on the device
  with a plan from `/api/ai/artifacts/:id/speech` ([Listening](listening.md)).

## Library retrieval

A question about the whole library (or one tag, or articles saved since a date)
can't send every article to the model, so it is answered in two steps, with no
embeddings and no provider calls for retrieval:

1. **Retrieve.**
   - The question's words go to the full-text index (`lib/search.ts`) as an
     any-word query. They are lowercased, stop words are dropped, and words
     are lightly stemmed; Chinese, Japanese, and Korean become overlapping
     two-character pieces.
   - The index proposes up to 60 articles. Their paragraphs are ranked with
     BM25, plus a boost for words in the title.
   - Paragraphs next to a match follow at a fraction of its score, because an
     answer often doesn't repeat the question's words.
   - At most 8 paragraphs come from one article, and 40 are kept.
2. **Answer.** Each kept paragraph becomes one numbered source, and the usual
   ask pipeline answers. Each citation carries `entryId`, `title`, and
   `paragraph`, and the web links to `/entries/<id>#paragraph-<index>`.

When retrieval finds nothing, the answer says so without calling the model,
and the reader isn't charged. `npm run eval:library -w @wallaby/web` measures
retrieval on a 100-article corpus with 20 questions
(`lib/ai/library-evaluation.ts`). On 2026-12-14 it found every answering
paragraph at k = 20 and 40 (the value used), and 84% at k = 5. The set is
small and was written alongside the retriever, so treat it as a regression
check. The integration test fails below 90%.

## Data model

| Model | Purpose |
| --- | --- |
| `Subscription` | One per user: `plan` (`free`, `plus`, `pro`), `status`, `source` (`stripe` or `admin`), Stripe IDs, and the period end |
| `AiUsage` | The credit ledger: feature, credits, input and output tokens, and time |
| `Notebook`, `NotebookSource` | A titled set of the reader's entries |
| `AiThread`, `AiMessage` | Chat history for an entry, a notebook, or the library (per `libraryTag`), with each answer's cited sources |
| `AiArtifact` | A summary, Studio document, audio overview script, illustration, or translation (with its `language`), and its job state |
| `Briefing` | One daily briefing: its date, status, notebook, and artifact |

## Plans and credits

`lib/billing/plans.ts` defines the plans and prices. The feature keys are
`summary`, `ask`, `library_ask`, `studio`, `translation`, `narration`,
`audio_overview`, `briefing`, and `illustration`.
- Each feature is checked with `assertEntitled` before it runs, and charged
  with `chargeCredits` after it succeeds.
- A refusal or a provider's content-filter result is reported as declined and
  not charged.
- The natural voice (`narration`) costs the instance nothing, but is part of
  Plus.

Stripe Checkout starts a subscription and the Customer Portal changes it. The
signed webhook (`/api/billing/webhook`) is the only thing that changes a paid
plan. Without Stripe, **Administration** grants plans directly.

## Privacy and safety

- Only the sources the reader chose are sent, and only when they use a
  feature; nothing is sent in the background.
- Model output is rendered as text with citation links, never as HTML.
- Illustrations are private to their owner. Deleting an entry or notebook
  deletes what was made from it.

## Quality checks

- `scripts/prompt-evaluation/evaluate.ts` runs every feature through the
  production prompts on purpose-written articles, and the provider bills for
  it. Automatic checks and model grading score each output; see
  [Testing](../development/testing.md#ai-prompts).
- With `gpt-6-luna` (December 2026), every task scored 4.5–5 out of 5.
  Turning reasoning effort on did not help, so it stays off.

## Later

- Native document citations with exact quotes, where the provider supports
  them.
- A dictionary-based phonemizer, to drop the GPL eSpeak-NG dependency (see
  [Listening](listening.md#licenses)).
