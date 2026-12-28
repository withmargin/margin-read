# Margin Read

[![CI](https://github.com/withmargin/margin-read/actions/workflows/ci.yml/badge.svg)](https://github.com/withmargin/margin-read/actions/workflows/ci.yml)
[![Release](https://github.com/withmargin/margin-read/actions/workflows/release.yml/badge.svg)](https://github.com/withmargin/margin-read/actions/workflows/release.yml)
[![CodeQL](https://github.com/withmargin/margin-read/actions/workflows/codeql.yml/badge.svg)](https://github.com/withmargin/margin-read/actions/workflows/codeql.yml)
[![GitHub Release](https://img.shields.io/github/v/release/withmargin/margin-read)](https://github.com/withmargin/margin-read/releases)
[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/clgdnabgpfiffmfdboefecbhggbepjde?label=chrome%20web%20store)](https://chromewebstore.google.com/detail/clgdnabgpfiffmfdboefecbhggbepjde)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Translations: [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md)

Margin Read is a privacy-first browser extension for bilingual webpage translation.

Privacy-first bilingual web translation that keeps the original text in place so you never lose context.

Margin keeps the original webpage text in place and inserts translated text below the matching source blocks, so readers can compare both versions without losing page context.

Repository: https://github.com/withmargin/margin-read

## Status

Margin is an early MVP for Chrome and Chromium browsers using Manifest V3.

The extension is usable for normal article pages, legacy text-heavy pages, and selected dynamic pages, but it is still under active development. Expect rough edges on highly interactive web apps, pages with unusual layout systems, and sites that aggressively rewrite their DOM.

## Features

- Translate the current webpage from the extension popup.
- Preserve original text and insert translations below matching source blocks.
- Detect readable text blocks such as paragraphs, headings, list items, and blockquotes.
- Handle legacy `table`, `font`, and `br`-separated pages.
- Avoid common non-reading areas such as navigation, forms, buttons, code blocks, hidden text, and page chrome.
- Use user-configured provider endpoints and API keys.
- Support OpenAI, Anthropic Claude, Google Gemini, and compatible provider adapters.
- Support local OpenAI-compatible runtimes such as LM Studio, Ollama, llama.cpp server, and omlx (Apple Silicon), plus Anthropic Messages API-compatible endpoints.
- Fetch provider model lists from the options page.
- Choose integrated or highlighted translation display styles.
- Show a floating page button (enabled by default) that starts translation only after the user clicks it. The button can be dragged vertically along the screen edge, remembers its position, adapts its shell to the page's light or dark background, and can be turned off from its close (×) control or the options page.
- Use session-only translation caching by default, with persistent and disabled cache options.
- Show popup diagnostics for text detection, queue state, and provider errors.
- Observe dynamically inserted content.
- Optimize X timeline cards and longform article pages by targeting readable content and avoiding profile names, action counts, media, and controls.

Margin does not include PDF translation, EPUB translation, subtitle translation, OCR, input box translation, cloud sync, accounts, social features, default telemetry, or an official paid translation quota system.

## Beta Testing

Beta testers can install Margin from the Chrome Web Store beta listing when
invited, from a GitHub Release ZIP, or from a local source build. See the
[Beta Testing Guide](docs/BETA_TESTING.md) for the full setup and feedback
workflow.

## Install From Source

For local development, load Margin as an unpacked extension:

```sh
corepack enable
pnpm install
pnpm build
```

Then:

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Select Load unpacked.
4. Choose the generated `apps/extension/dist/` directory.
5. Open Margin options.
6. Configure a provider, API key, model, target language, and cache behavior.
7. Open a webpage and click Translate this page from the Margin popup.

## Provider Setup

No API key is bundled with Margin. Users provide their own raw provider API key without a `Bearer` prefix.

Built-in providers use default endpoints:

```text
OpenAI: https://api.openai.com/v1/chat/completions
Anthropic Claude: https://api.anthropic.com/v1/messages
Google Gemini: https://generativelanguage.googleapis.com/v1beta/models
```

The endpoint field is shown only for compatible / Local LLM setups, where the user is expected to choose or enter a local endpoint.

The Fetch models action reads available models from the selected provider:

- OpenAI: `GET /v1/models`
- Anthropic Claude: `GET /v1/models`
- Google Gemini: `GET /v1beta/models`
- OpenAI Compatible / Anthropic Compatible: `GET /v1/models`

Fetched models appear in the model selector. Margin keeps the currently configured model as an option when a provider default or previously saved model is not returned by the provider list.

## Privacy

Margin sends only selected text segments to the configured provider. It does not send full page HTML by default, does not require login, does not use cloud sync, and does not include telemetry by default.

Provider requests are made by the extension service worker using the endpoint and API key configured by the user. Provider privacy depends on the endpoint and model provider you choose.

API keys are stored in browser extension storage. Treat the browser profile as part of your trusted environment.

## X Optimization

Margin includes an optional X-specific detector for timeline cards and longform article pages. When enabled, it targets `tweetText` content inside tweet articles and readable blocks inside X article views instead of scanning every visible text node.

Quoted posts are disabled by default and can be enabled from options. Posts that X already marks as translated are skipped by default to avoid duplicate translation.

## Local LLMs

Margin supports local LLM runtimes through compatible providers:

- OpenAI Compatible uses the OpenAI-style `/v1/chat/completions` API.
- Anthropic Compatible uses the Anthropic Messages-style `/v1/messages` API with tool `input_schema` structured output. It is a wire-protocol option for compatible local or gateway endpoints, not a separate Anthropic-hosted service.

Both compatible providers allow an empty API key and use lower default translation concurrency for local inference. If an Anthropic-compatible gateway requires a key, Margin sends it as `Authorization: Bearer ...`.

Common compatible endpoints:

```text
LM Studio: http://localhost:1234/v1/chat/completions
Ollama: http://localhost:11434/v1/chat/completions
llama.cpp server: http://localhost:8080/v1/chat/completions
omlx: http://localhost:8000/v1/chat/completions
Generic Anthropic-compatible: http://localhost:8000/v1/messages
Ollama Anthropic compatibility: http://localhost:11434/v1/messages
```

To use a local runtime:

1. Start the local model server.
2. Open Margin options.
3. Select OpenAI Compatible for `/v1/chat/completions`, or Anthropic Compatible for `/v1/messages`.
4. Select an OpenAI-compatible endpoint preset, or enter the endpoint URL shown by your runtime.
5. Leave API key empty unless your local gateway requires one.
6. Click Fetch models and choose a served model from the model selector.
7. For OpenAI Compatible, keep Request JSON mode enabled when supported. Disable it if the local runtime rejects the `response_format` request field.

Runtime notes:

- LM Studio commonly serves OpenAI-compatible requests at `http://localhost:1234/v1/chat/completions`.
- Ollama requires its OpenAI-compatible API to be available at `http://localhost:11434/v1/chat/completions`.
- Ollama can also expose Anthropic-compatible requests at `http://localhost:11434/v1/messages`. Margin sends tools for structured output but does not force `tool_choice` for Anthropic-compatible endpoints, because some compatible runtimes accept tools but do not support forced tool selection.
- llama.cpp server must be started with an OpenAI-compatible HTTP server enabled, commonly at `http://localhost:8080/v1/chat/completions`.
- omlx is an Apple Silicon MLX inference server. Start it with `omlx serve` (zero-config, models from `~/.omlx/models`) or `omlx serve --model-dir /path/to/models`; the OpenAI-compatible API becomes available at `http://localhost:8000/v1/chat/completions`.
- If Fetch models fails, confirm the local server is running, the endpoint URL ends with `/v1/chat/completions` or `/v1/messages`, and the runtime exposes a compatible `/v1/models` endpoint.

Local model quality, speed, context length, and JSON reliability depend on the model and runtime. Instruct models with strong multilingual ability are recommended for translation.

## Local Development

Install dependencies:

```sh
corepack enable
pnpm install
```

Run the dev server with hot reloading (Vite + CRXJS). Load `apps/extension/dist/`
as an unpacked extension once, then edit source and the extension reloads
automatically:

```sh
pnpm --filter @margin/extension dev
```

Run type checks:

```sh
pnpm check
```

Run lint:

```sh
pnpm lint
```

Run extension manifest and security checks:

```sh
pnpm build:extension
pnpm check:extension
```

Run tests with coverage:

```sh
pnpm test
```

One test run produces two reports in `apps/extension/coverage/`. CI publishes both
as the `extension-coverage` artifact.

- `coverage-summary.json` includes every TypeScript source under `src/`, including
  unimported entry points. Only tests and type declarations are excluded.
- `core-summary.json` covers background, shared and content modules except the
  content script entry point. It enforces 95% lines, statements and functions
  and 90% branches.

Both reports now enforce the same minimums. The full extension passed the
intermediate 92% line, statement and function target and 87% branch target
once the popup, settings and page entry points were covered.

Run Chromium integration tests against the production extension build. Install
the test browser once per Playwright version. The tests use temporary profiles,
local fixtures and a loopback provider with synthetic translations. No API key
is required. Failure diagnostics go to `artifacts/browser-tests/`.

```sh
pnpm --filter @margin/extension exec playwright install chromium
pnpm test:e2e
```

Check the website with Node 24. This compares the raw English and Traditional
Chinese dictionaries, runs Astro diagnostics, builds the site and verifies
the generated homepages, language switcher, legal pages and internal links
without fetching external resources.

```sh
pnpm check:website
```

Build the extension:

```sh
pnpm build:extension
```

The build uses Vite with the CRXJS plugin (Rolldown under the hood) and writes the unpacked extension to `apps/extension/dist/`.

## Project Structure

```text
apps/extension/src/background/     Service worker, provider requests, settings, and cache flow
apps/extension/src/content/        Page text detection, queueing, and translation insertion
apps/extension/src/options/        Extension options page
apps/extension/src/popup/          Popup UI and diagnostics
apps/extension/src/background/providers/      Provider adapters
apps/extension/src/shared/         Shared types, defaults, storage, and messages
apps/extension/public/             Static assets (icons) copied verbatim into the build
apps/extension/*.html              Popup and options HTML entry points
apps/extension/scripts/            Build and extension validation scripts
docs/                              Product, roadmap, principles, and threat model
```

## Troubleshooting

Enable Debug mode in Margin options when a page appears enabled but no translations are inserted. The popup will show the current page detection count, queued blocks, running requests, pending translations, completed translations, error count, the latest error, and a sample detected text block.

Use those values to separate the main failure modes:

- `Detected blocks: 0` means the content script did not find readable text on the page.
- A positive detected count with no running requests usually means the translation queue needs attention.
- Error blocks or a latest error usually point to provider configuration, authentication, model, endpoint, or response format problems.

## Known Limitations

- Firefox is not the primary target yet.
- Site-specific DOM handling is limited to a few high-value cases.
- Highly dynamic web apps may move or remove translation blocks.
- Large pages are translated in batches, so translations may appear progressively.
- Provider rate limits, model availability, and output quality depend on the configured provider.

## Documentation

- [Product Requirements](docs/PRD.md)
- [Project Principles](docs/PRINCIPLES.md)
- [Threat Model](docs/THREAT_MODEL.md)
- [Roadmap](docs/ROADMAP.md)
- [Beta Testing Guide](docs/BETA_TESTING.md)
- [Release Checklist](docs/RELEASE_CHECKLIST.md)

## License

MIT
