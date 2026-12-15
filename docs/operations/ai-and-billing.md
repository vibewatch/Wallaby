# AI and billing

How to set up Studio's AI providers, the voice model files, and Stripe billing.
Studio is optional. Without a provider, its features explain why they are
unavailable, and everything else keeps working. How Studio is built is in
[Studio architecture](../architecture/studio.md).

**Administration** shows the text and image provider and model in use, and
lets an administrator set any account's plan.

## Text provider

The text provider makes summaries, answers, Studio documents, translations,
audio overview scripts, and briefings. `WALLABY_AI_PROVIDER` chooses one; when
it is unset, the first provider with credentials is used, in the order below.

| Provider | Variables |
| --- | --- |
| `anthropic` | `ANTHROPIC_API_KEY`, or `ANTHROPIC_AUTH_TOKEN` with `ANTHROPIC_BASE_URL` for a gateway. `WALLABY_AI_MODEL` defaults to `claude-opus-5-5`. Set `WALLABY_AI_FALLBACKS=off` for gateways that reject the server-side fallback parameter |
| `azure-openai` | `AZURE_OPENAI_ENDPOINT` (`https://<resource>.openai.azure.com`, or a Foundry resource's `https://<resource>.services.ai.azure.com`), `AZURE_OPENAI_DEPLOYMENT` (the deployment name), and `AZURE_OPENAI_API_KEY`. Without a key, Microsoft Entra ID is used (see [Entra ID](#microsoft-entra-id)) |
| `openai` | `OPENAI_API_KEY` and `WALLABY_AI_MODEL`. `OPENAI_BASE_URL` points it at any OpenAI-compatible server instead |
| `none` | Turns Studio off |

- The model needs structured outputs (JSON schema) for Studio documents.
- `WALLABY_AI_REASONING=on` sends each feature's effort as `reasoning_effort`,
  for OpenAI reasoning models. Leave it off for models that reject it.
- After changing the model or the prompts, run the
  [prompt evaluation](../development/testing.md#ai-prompts) before routing
  readers' requests to it.

### Limits and timeouts

- **Calls in flight.** Each reader may have at most two AI calls in flight:
  answers being written, and Studio items (documents, audio overviews,
  illustrations, translations, briefings) queued or running. More are refused
  with `429 too_many_ai_requests` until one finishes. `WALLABY_AI_MAX_IN_FLIGHT`
  changes the number.
- **Credits.** Checking the reader's credits and taking the place happen in one
  transaction under a per-reader lock, in the web and worker processes alike,
  and the credits of calls in flight count as spent, so concurrent requests
  can't overspend. An answer's place is freed when it is charged or fails; one
  left by a stopped process expires after 10 minutes. A Studio item holds its
  place while queued or running (at most 30 minutes after it was last touched).
- **Timeouts.** Each provider request may take 2 minutes for an answer, 3 for a
  document, and 6 for an audio overview's script, per attempt (failed requests
  are retried twice). Image requests may take 3 minutes.

**Administration → Usage** shows AI calls, input and output tokens, and
credits per day and feature for the last 14 days.

The production deployment uses `gpt-6-luna` on Azure AI Foundry, signed in with
a service principal; its settings are in
[VM deployment](vm-deployment.md#studios-ai-provider).

## Image provider

Images are only for illustrations, a Pro feature.

| Variable | Meaning |
| --- | --- |
| `WALLABY_IMAGE_ENDPOINT` | The full image generation URL: `https://<resource>.services.ai.azure.com/mai/v1/images/generations` (MAI), an Azure OpenAI deployment's `…/images/generations`, or `https://api.openai.com/v1/images/generations` |
| `WALLABY_IMAGE_MODEL` | The model or deployment name, such as `MAI-Image-2.6-Flash` |
| `WALLABY_IMAGE_API_KEY` | A key, sent as `api-key` to Azure and as a bearer token elsewhere. Without one, Microsoft Entra ID is used |
| `WALLABY_IMAGE_SIZE` | The requested size, `1536x1024` by default; the stored WebP is at most 1,600 pixels wide |

## Microsoft Entra ID

Without a key, Azure requests use `@azure/identity`'s default chain, in this
order:
1. a service principal from `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, and
   `AZURE_CLIENT_SECRET`;
2. workload identity;
3. a managed identity on Azure (set `AZURE_CLIENT_ID` when the host has
   several);
4. the Azure CLI, in development.

The identity needs the **Cognitive Services OpenAI User** role for Azure OpenAI,
or **Cognitive Services User** for MAI images, on that resource only.

## Voices

The voices need no configuration.

| Variable | Meaning |
| --- | --- |
| `WALLABY_TTS_ASSETS=required` | Make a build fail when the English model can't be fetched. By default, a build without network access succeeds and offers only the browser's voices |
| `WALLABY_TTS_MODEL_BASE_URL` | Fetch the English model at build time from a mirror |
| `WALLABY_SPEECH_MODEL_DIR` | Where the server keeps the Chinese model's files (default `storage/speech-models`; `/app/storage/speech-models` in the image) |
| `WALLABY_SPEECH_MODEL_MIRROR` | Fetch the Chinese model from a mirror; Hugging Face is not reachable from mainland China |

- **English.** `npm run build` and `npm run dev` fetch the English model,
  pinned and checked by SHA-256, into `public/tts/`.
- **Chinese.** The server fetches the Chinese model on first use. To provide
  it by hand instead, put the files under `WALLABY_SPEECH_MODEL_DIR` with the
  names in `lib/ondevice-tts/speech-models.ts`.

## Billing with Stripe

Without Stripe, the billing pages explain that plans are granted by the
administrator, and **Administration** sets each account's plan. This is how a
self-hosted instance turns Studio on for its own readers. With Stripe:

| Variable | Meaning |
| --- | --- |
| `STRIPE_SECRET_KEY` | The secret API key |
| `STRIPE_WEBHOOK_SECRET` | The signing secret of the webhook endpoint `https://<host>/api/billing/webhook`, which receives `checkout.session.completed` and `customer.subscription.created`, `.updated`, and `.deleted` |
| `STRIPE_PRICE_PLUS`, `STRIPE_PRICE_PRO` | The recurring price ID of each plan |

Plans, credits, and prices are defined in `lib/billing/plans.ts`. The prices
readers see are in [the Studio guide](../user-guide/studio.md#plans-and-credits).

## Start-up checks

In production, start-up fails when a provider is half-configured:
- a chosen provider missing its settings;
- an Azure OpenAI or image endpoint that isn't HTTPS;
- an image endpoint without a model;
- a Stripe key without its webhook secret.

It warns about a test-mode Stripe key, Stripe without prices, and Studio
settings without a text provider.
