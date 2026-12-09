# Roadmap — Involvex AI Agent

**Source of truth** for the product backlog. Idea details and status tags for
older brainstorm items live in [`suggestions.md`](suggestions.md) (archive).

Status legend: ✅ done · ⏭ planned · ⏸ later · ❌ won't do

Prioritization rules (all planned work must fit these):

1. Manifest V3 + vanilla JS + no npm/build step
2. High daily-use value for chat / agent users
3. Low risk to Android tab-panel UX
4. Reuse existing surfaces (`panel.*`, `options.*`, `backup.js`, `providers.js`,
   `background.js`)
5. Defer multi-user infra and plugin marketplaces

```
v0.12.0 (today) → Later
```

---

## Done ✅

### Core

- On-tap chat panel (tab-based, Android-safe)
- Page reading + grounded Q&A
- Selection actions (explain / translate / rewrite)
- Agent mode (`read_page` / `click` / `fill` / `navigate` / `scroll` /
  `wait_for_element` / `scroll_to_element` / `extract_data`, 8-step cap)
- Providers: Gemini, OpenAI, Anthropic, OpenRouter, OpenCode Zen, Custom
  (OpenAI-compatible), Ollama
- Model dropdown + live model listing
- Private-Gist backup/restore of bookmarks + settings + extension list
- `.env` token loading
- Custom icon set
- Export session as Markdown

### v0.4.0

- Scheduled auto-backup (`chrome.alarms`) with last-synced indicator
- Streaming SSE responses (Gemini + OpenAI-compatible) in Ask mode
- Per-provider quick switch in panel header

### v0.5.0

- Chat history persistence with search (reopen/delete, 50-chat cap)
- Prompt library — editable quick-prompt chips in Settings
- Extension restore links after a Gist restore
- ccache / WSL2 build docs for custom browser APKs

### v0.6.x

- History panel bottom-sheet / Android overlay fixes
- FastVLM LiteRT vision provider + PC bridge script
- Page RAG (TF-IDF + optional Ollama embeddings)
- Prompt library JSON export/import
- Gist chat history sync (optional include on backup; merge on restore)
- Mobile composer / Chats / Export polish (through 0.6.5)

### v0.8.0

- Agent streaming, per-site allow/deny, safety confirmations
- Tools: `wait_for_element`, `scroll_to_element`, `extract_data`
- Agent step bar with pause/cancel

### v0.9.0

- Image attachment (#47) — shared 📎 composer button, Ask-mode only
- PDF summarization (#48) — vanilla `src/pdf.js` extractor through RAG path
- Agent recipes subset (#51) — 3 starter `🤖` chips in Agent-mode empty state
- Provider vision fixes — Anthropic blocks, Ollama multi-image, Gemini-stream images
- Session storage hygiene — dataURLs stripped before persist

### v0.10.0

- Slash commands (#54) — `/help /new /export /summarize /eli5 /translate
  /extract /agent /ask` with composer autocomplete; exact-match only,
  passthrough fallback, `/help` costs no tokens

### v0.11.0

- Stop generation (#39) — Ask-mode Stop aborts `chat`/`chatStream`; keeps
  partial reply
- Copy-code on fenced blocks (#40) — per-`<pre>` Copy in the panel
- Token/cost meter + reasoning display (#41) — already shipping; documented
  here so Later does not re-plan it
- Summarize / ELI5 / Translate templates (#46) — covered by slash commands
  (#54); no separate chip set

### v0.12.0

- In-conversation search (#42) — `Ctrl`/`Cmd`+`F` find bar on the open thread
- Response language (#43) — Settings selector; Ask system-prompt suffix only
- Retry with backoff (#44) — transport-only retries in `chat()` / stream fallback
- Provider health / Load-models hints (#45) — Ollama CORS + empty-list copy

**Note:** Prompt library values already ride along in the full settings Gist
backup when `includePrompts` is enabled. Without the flag, prompts are omitted
from the Gist and local chips are kept on restore.

---

## v0.7 ✅ — UX polish & control (extension-only)

Shipped in **0.7.0**:

| Item | Notes |
| --- | --- |
| Keyboard shortcuts | `Ctrl+Shift+A/N/G/R` via `chrome.commands` |
| Response regenerate | Button on latest assistant message |
| Light / dark theme | System / Dark / Light in Settings |
| Custom system prompts | Editable Ask + Agent base prompts |
| Prompt-library Gist UX | `includePrompts` checkbox + restore keep-local when omitted |
| Screenshot-to-vision polish | Article crop + resize/compress in `captureTabScreenshot` |

---

## v0.8 ✅ — Agent depth & safety

Shipped in **0.8.0**:

| Item | Notes |
| --- | --- |
| Streaming in agent mode | Uses `chatStream` when provider supports it |
| Per-site agent allow/deny | Settings → Agent sites |
| Agent safety confirmations | Navigate + sensitive clicks |
| Expanded tools | `wait_for_element`, `scroll_to_element`, `extract_data` |
| Agent step clarity | Numbered steps + Pause / Cancel bar |

---

## v0.9 ⏩ — Near-term quick wins

- **JSON parsing robustness** ✅ — Fix `parseAction` to reliably handle fenced/non-fenced JSON output from agent
- **Agent "continue" after step limit** ✅ — Allow continuing agent loops beyond 8 steps when user requests
- **Agent debugging info** ✅ — Show truncated raw output when `parseAction` fails, for troubleshooting
- **Panel keyboard shortcut enhancer** ✅ — Display available shortcuts in panel header
- **Conversation virtualization** ✅ — Render only visible messages + buffer; "Load older" indicator for long histories; auto-trim at 50 messages
- **Caching system** ✅ — Page content cache (localStorage, 10-min TTL); reduces redundant extractions on repeated asks
- **Minimal automated tests** ✅ — Test suite for rag.js pure functions (chunkText, tokenize, TF-IDF scoring); no npm build step required

---

## Later ⏸ — platform & research

Do not schedule into near releases unless a concrete need appears.

### Product depth

| Item | Why parked |
| --- | --- |
| Multi-turn conversation memory | New persistence + retrieval model; large UX surface |
| Context window management UI | Shipped (section picker + char estimates); token meter (#41) tracked separately |
| Message pinning / bookmarks | Shipped (📌/★ + localStorage); folders/tags (#49) tracked separately |
| Voice input/output | Platform permission + Android variability |
| Multi-language UI (i18n) | Large string surface; response-language (#43) shipped in v0.12.0 |
| In-conversation search (#42) | ✅ Shipped in v0.12.0 |
| Response language (#43) | ✅ Shipped in v0.12.0 |
| Retry with backoff (#44) | ✅ Shipped in v0.12.0 |
| Provider health / Load-models hint (#45) | ✅ Shipped in v0.12.0 |
| Image attachment (#47) | ✅ Shipped in v0.9.0 |
| PDF summarization (#48) | ✅ Shipped in v0.9.0 |
| Agent recipes subset (#51) | ✅ Shipped — 3 starter `🤖` chips via `AGENT_RECIPES`; custom recipes later |
| Stop generation (#39) | ✅ Shipped in v0.11.0 |
| Copy-code (#40) | ✅ Shipped in v0.11.0 |
| Token/cost meter (#41) | ✅ Already shipping (session usage meter + reasoning) |
| Summarize/ELI5/Translate templates (#46) | ✅ Covered by slash commands (#54) |

### Integrations / infra

| Item | Why parked |
| --- | --- |
| MEGA backup backend | Needs MEGA SDK; Gist stays default (serverless, free) |
| Notion / Obsidian / Slack / email / calendar | Scope creep; export Markdown covers the common case |
| Local REST API / webhooks / CLI | MV3 service-worker constraints; not core |
| Plugin system / marketplace | Conflicts with no-build, self-contained extension |
| Real-time collaboration / conversation VCS | Multi-user infra; single-user product |

### Hygiene (when capacity allows)

- Optional local usage analytics (opt-in only)
- Conversation virtualization / response caching
- Minimal automated tests for providers + backup pure functions (prefer no npm)
- Incremental CSP / privacy dashboard (not a rewrite)

### Won't do ❌ (unless requirements change)

- Extension-to-extension storage reading — fragile and permission-hostile
- Custom theme marketplace / full markdown WYSIWYG / Zapier-style automation —
  out of scope for a lean MV3 extension

---

*Last prioritized: December 2026 (v0.12.0 cut with #42–#45; remaining #49/#50/#52/#53 stay in Later).*
