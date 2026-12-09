export const PROVIDERS = {
  gemini: {
    label: "Google Gemini",
    defaultModel: "gemini-2.0-flash",
    needsKey: true,
    supportsVision: true,
    knownModels: [
      "gemini-2.0-flash",
      "gemini-2.0-flash-lite",
      "gemini-1.5-flash",
      "gemini-1.5-pro",
    ],
  },
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-4o-mini",
    needsKey: true,
    supportsVision: true,
    knownModels: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "o4-mini"],
  },
  anthropic: {
    label: "Anthropic Claude",
    defaultModel: "claude-3-5-haiku-latest",
    needsKey: true,
    knownModels: [
      "claude-3-5-haiku-latest",
      "claude-3-5-sonnet-latest",
      "claude-3-7-sonnet-latest",
    ],
  },
  openrouter: {
    label: "OpenRouter",
    defaultModel: "openrouter/auto",
    needsKey: true,
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    knownModels: [
      "openrouter/auto",
      "deepseek/deepseek-chat",
      "google/gemini-2.0-flash-001",
      "anthropic/claude-3.5-haiku",
      "meta-llama/llama-3.3-70b-instruct",
      "qwen/qwen-2.5-72b-instruct",
    ],
  },
  opencode: {
    label: "OpenCode Zen",
    defaultModel: "mimo-v2.5-free",
    needsKey: true,
    defaultBaseUrl: "https://opencode.ai/zen/v1",
    knownModels: [
      "mimo-v2.5-free",
      "deepseek-v4-flash-free",
      "nemotron-3-ultra-free",
      "north-mini-code-free",
      "big-pickle",
      "claude-haiku-4-5",
      "claude-sonnet-5",
      "gemini-3-flash",
      "gpt-5-nano",
      "gpt-5.1-codex-mini",
      "deepseek-v4-flash",
      "glm-5",
      "kimi-k2.5",
      "qwen3.5-plus",
    ],
    hint: "OpenAI-compatible. Free models end with -free (e.g. mimo-v2.5-free).",
  },
  custom: {
    label: "Custom (OpenAI-compatible)",
    defaultModel: "",
    needsKey: false,
    defaultBaseUrl: "http://localhost:8080/v1",
    knownModels: [],
    hint: "For OpenCode, Kilo Code, LM Studio, vLLM, or any OpenAI-compatible server.",
  },
  ollama: {
    label: "Local (Ollama)",
    defaultModel: "qwen2.5:3b",
    needsKey: false,
    defaultBaseUrl: "http://localhost:11434",
    knownModels: [
      "qwen2.5:3b",
      "llama3.2:3b",
      "phi3.5",
      "gemma2:2b",
      "llava:7b",
      "moondream",
    ],
    supportsVision: true,
    visionModels: ["llava:7b", "llava", "moondream", "bakllava"],
  },
  fastvlm: {
    label: "FastVLM (LiteRT local)",
    defaultModel: "fastvlm-0.5b",
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:8765/v1",
    knownModels: ["fastvlm-0.5b"],
    supportsVision: true,
    hint: "Run scripts/fastvlm-bridge.py with FastVLM-0.5B.litertlm from huggingface.co/litert-community/FastVLM-0.5B",
  },
};

export function providerSupportsVision(provider) {
  return !!PROVIDERS[provider]?.supportsVision;
}

/// Builds a user message, optionally attaching images for vision models.
/// `image` accepts a single dataURL or an array of dataURLs (user upload + screenshot).
export function buildUserMessage(text, image) {
  const list = (Array.isArray(image) ? image : [image]).filter(Boolean);
  if (!list.length) return { role: "user", content: text };
  return {
    role: "user",
    content: [
      { type: "text", text },
      ...list.map((url) => ({ type: "image_url", image_url: { url } })),
    ],
  };
}

function messageHasImage(messages) {
  return messages.some(
    (m) =>
      Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"),
  );
}

function extractAllImageDataUrls(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((p) => p.type === "image_url")
    .map((p) => p.image_url?.url)
    .filter(Boolean);
}

function parseDataUrl(url) {
  const match = String(url || "").match(/^data:([^;]+);base64,(.+)$/s);
  return match ? { mime: match[1], data: match[2] } : null;
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

const DEFAULT_TIMEOUT_MS = 90000;

async function request(url, { method = "POST", headers = {}, body, signal }) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText} ${detail}`.trim());
  }
  const text = await res.text().catch(() => "");
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new Error(
      `[non-json 200] ${res.status} ${res.statusText} ${text.slice(0, 500).trim()}`,
    );
  }
}

function baseUrlFor(provider, cfg) {
  return (cfg.baseUrl || PROVIDERS[provider]?.defaultBaseUrl || "").replace(
    /\/$/,
    "",
  );
}

/// True when `err` is a user/timeout abort (DOMException or fetch abort).
export function isAbortError(err) {
  if (!err) return false;
  if (err.name === "AbortError") return true;
  return /abort(ed)?/i.test(String(err.message || err));
}

/// Transport-only failures worth a short backoff (#44). Never retries auth,
/// bad requests, or parse errors.
export function isRetryableError(err) {
  if (!err || isAbortError(err)) return false;
  const msg = String(err.message || err);
  if (/^401\b|^403\b|unauthorized|invalid.*api.?key|api.?key.*(missing|invalid)/i.test(msg)) {
    return false;
  }
  if (/^400\b|^404\b|^422\b/i.test(msg)) return false;
  if (/^429\b|^502\b|^503\b|^504\b/i.test(msg)) return true;
  if (/failed to fetch|networkerror|load failed|econnreset|etimedout|socket/i.test(msg)) {
    return true;
  }
  return false;
}

const RETRY_MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 400;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
      return;
    }
    const t = setTimeout(resolve, ms);
    if (!signal) return;
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/// Runs `fn` up to `RETRY_MAX_ATTEMPTS` times with exponential backoff on
/// retryable transport errors. Aborts immediately when `signal` is aborted.
export async function withBackoff(fn, { signal = null, label = "request" } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= RETRY_MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
    try {
      return await fn(attempt);
    } catch (e) {
      lastErr = e;
      if (isAbortError(e) || !isRetryableError(e) || attempt >= RETRY_MAX_ATTEMPTS) {
        throw e;
      }
      const wait = RETRY_BASE_MS * Math.pow(2, attempt - 1);
      console.warn(
        `[involvex] ${label} failed (attempt ${attempt}/${RETRY_MAX_ATTEMPTS}): ${String(e.message || e)}; retrying in ${wait}ms`,
      );
      await sleep(wait, signal);
    }
  }
  throw lastErr;
}

/// Wire an optional external AbortSignal into `controller` (timeout still applies).
function linkAbortSignal(controller, signal) {
  if (!signal) return () => {};
  if (signal.aborted) {
    controller.abort();
    return () => {};
  }
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

/// Sends a chat completion to the configured provider and returns plain text.
///
/// `messages` is a list of `{ role: "system"|"user"|"assistant", content }`.
/// Optional `signal` cancels the in-flight request (e.g. panel Stop).
export async function chat(settings, messages, out = null, signal = null) {
  const provider = settings.provider;
  const info = PROVIDERS[provider];
  if (!info) {
    throw new Error(
      `Unknown provider: ${provider}. Reload the Involvex AI extension (v0.6.1+) on the phone.`,
    );
  }
  const cfg = settings[provider] || {};
  const model = cfg.model || info.defaultModel;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const unlink = linkAbortSignal(controller, signal);
  try {
    return await withBackoff(
      async () => {
        switch (provider) {
          case "gemini":
            return await chatGemini(
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              out,
            );
          case "openai":
            return await chatOpenAiCompatible(
              "https://api.openai.com/v1/chat/completions",
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              {},
              out,
            );
          case "openrouter":
            return await chatOpenAiCompatible(
              `${baseUrlFor("openrouter", cfg)}/chat/completions`,
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              {
                "HTTP-Referer": "https://involvex.browser",
                "X-Title": "Involvex AI",
              },
              out,
            );
          case "opencode":
            return await chatOpenAiCompatible(
              `${baseUrlFor("opencode", cfg)}/chat/completions`,
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              {},
              out,
            );
          case "custom":
            return await chatOpenAiCompatible(
              `${baseUrlFor("custom", cfg)}/chat/completions`,
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              {},
              out,
            );
          case "anthropic":
            return await chatAnthropic(
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              out,
            );
          case "ollama":
            return await chatOllama(
              baseUrlFor("ollama", cfg),
              model,
              messages,
              controller.signal,
              out,
            );
          case "fastvlm":
            return await chatOpenAiCompatible(
              `${baseUrlFor("fastvlm", cfg)}/chat/completions`,
              cfg.apiKey,
              model,
              messages,
              controller.signal,
              {},
              out,
            );
          default:
            if (info.defaultBaseUrl && provider !== "ollama") {
              return await chatOpenAiCompatible(
                `${baseUrlFor(provider, cfg)}/chat/completions`,
                cfg.apiKey,
                model,
                messages,
                controller.signal,
                {},
                out,
              );
            }
            throw new Error(
              `Unknown provider: ${provider}. Reload the Involvex AI extension (v0.6.1+) on the phone.`,
            );
        }
      },
      { signal: controller.signal, label: `chat/${provider}` },
    );
  } finally {
    clearTimeout(timer);
    unlink();
  }
}

/// Fetches the list of available model ids from the provider, when supported.
export async function listModels(settings) {
  const provider = settings.provider;
  const cfg = settings[provider] || {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    switch (provider) {
      case "gemini": {
        if (!cfg.apiKey) throw new Error("Set the Gemini API key first.");
        const data = await request(
          `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cfg.apiKey)}`,
          { method: "GET", signal: controller.signal },
        );
        return (data.models || [])
          .filter((m) =>
            (m.supportedGenerationMethods || []).includes("generateContent"),
          )
          .map((m) => m.name.replace(/^models\//, ""));
      }
      case "openai": {
        if (!cfg.apiKey) throw new Error("Set the OpenAI API key first.");
        const data = await request("https://api.openai.com/v1/models", {
          method: "GET",
          headers: { Authorization: `Bearer ${cfg.apiKey}` },
          signal: controller.signal,
        });
        return (data.data || []).map((m) => m.id).sort();
      }
      case "openrouter": {
        const data = await request(`${baseUrlFor("openrouter", cfg)}/models`, {
          method: "GET",
          signal: controller.signal,
        });
        return (data.data || []).map((m) => m.id).sort();
      }
      case "opencode": {
        const headers = cfg.apiKey
          ? { Authorization: `Bearer ${cfg.apiKey}` }
          : {};
        const data = await request(`${baseUrlFor("opencode", cfg)}/models`, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        return (data.data || []).map((m) => m.id);
      }
      case "custom": {
        const headers = cfg.apiKey
          ? { Authorization: `Bearer ${cfg.apiKey}` }
          : {};
        const data = await request(`${baseUrlFor("custom", cfg)}/models`, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        return (data.data || []).map((m) => m.id).sort();
      }
      case "ollama": {
        const data = await request(`${baseUrlFor("ollama", cfg)}/api/tags`, {
          method: "GET",
          signal: controller.signal,
        });
        return (data.models || []).map((m) => m.name).sort();
      }
      case "fastvlm": {
        const data = await request(`${baseUrlFor("fastvlm", cfg)}/models`, {
          method: "GET",
          signal: controller.signal,
        });
        return (data.data || []).map((m) => m.id);
      }
      case "anthropic":
      default:
        return PROVIDERS[provider].knownModels.slice();
    }
  } finally {
    clearTimeout(timer);
  }
}

/// Per-token pricing cache: `${baseUrl}|${model}` -> { prompt, completion }.
const pricingCache = new Map();

/// Returns per-token `{ prompt, completion }` prices for OpenAI-compatible
/// providers that publish pricing on their `/models` endpoint
/// (Kilo gateway, OpenRouter; per-token decimal strings like "0.000003").
/// Returns null when unavailable — callers then show tokens only.
export async function getModelPricing(settings) {
  const provider = settings.provider;
  const cfg = settings[provider] || {};
  const model = cfg.model || PROVIDERS[provider]?.defaultModel;
  if (!model) return null;
  let base = "";
  let headers = {};
  if (provider === "openrouter") {
    base = baseUrlFor("openrouter", cfg);
  } else if (provider === "opencode") {
    base = baseUrlFor("opencode", cfg);
    if (cfg.apiKey) headers = { Authorization: `Bearer ${cfg.apiKey}` };
  } else if (provider === "custom" || provider === "fastvlm") {
    base = baseUrlFor(provider, cfg);
    if (cfg.apiKey) headers = { Authorization: `Bearer ${cfg.apiKey}` };
  } else if (provider === "openai") {
    return null; // OpenAI /models carries no pricing; skip the request.
  } else {
    return null;
  }
  if (!base) return null;
  const key = `${base}|${model}`;
  if (pricingCache.has(key)) return pricingCache.get(key);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let entry = null;
    try {
      const data = await request(`${base}/models`, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      const list = data?.data || [];
      entry = list.find((m) => m.id === model || m.name === model) || null;
    } finally {
      clearTimeout(timer);
    }
    const p = entry?.pricing;
    const price = (v) => {
      const n = typeof v === "string" ? parseFloat(v) : Number(v);
      return isFinite(n) && n >= 0 ? n : null;
    };
    const out =
      p && price(p.prompt) != null && price(p.completion) != null
        ? { prompt: price(p.prompt), completion: price(p.completion) }
        : null;
    pricingCache.set(key, out);
    return out;
  } catch (_) {
    pricingCache.set(key, null);
    return null;
  }
}

function splitSystem(messages) {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const rest = messages.filter((m) => m.role !== "system");
  return { system, rest };
}

async function chatGemini(apiKey, model, messages, signal, out = null) {
  if (!apiKey) throw new Error("Gemini API key not set (open Options).");
  const { system, rest } = splitSystem(messages);
  const contents = rest.map((m) => {
    const role = m.role === "assistant" ? "model" : "user";
    if (Array.isArray(m.content)) {
      const parts = [];
      for (const p of m.content) {
        if (p.type === "text") parts.push({ text: p.text });
        else if (p.type === "image_url") {
          const url = p.image_url?.url || "";
          const match = url.match(/^data:([^;]+);base64,(.+)$/s);
          if (match) {
            parts.push({
              inline_data: { mime_type: match[1], data: match[2] },
            });
          }
        }
      }
      return { role, parts };
    }
    return { role, parts: [{ text: m.content }] };
  });
  const body = { contents };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const data = await request(url, { body, signal });
  collectUsage(out, data?.usageMetadata);
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .map((p) => p.text || "")
    .join("")
    .trim();
}

async function chatOpenAiCompatible(
  url,
  apiKey,
  model,
  messages,
  signal,
  extraHeaders = {},
  out = null,
) {
  const headers = { ...extraHeaders };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const normalized = messages.map((m) => {
    if (typeof m.content === "string" || Array.isArray(m.content)) return m;
    return { ...m, content: String(m.content) };
  });
  const attempt = (withTemp) =>
    request(url, {
      headers,
      body: {
        model,
        messages: normalized,
        ...(withTemp ? { temperature: 0.3 } : {}),
      },
      signal,
    });
  let data;
  try {
    data = await attempt(true);
  } catch (e) {
    if (
      /^400\b/.test(String((e && e.message) || "")) &&
      isTemperatureError(e.message)
    ) {
      console.warn(
        `[involvex] ${url} rejected temperature, retrying without it`,
      );
      data = await attempt(false);
    } else {
      throw e;
    }
  }
  throwIfPayloadError(data);
  collectUsage(out, data?.usage);
  const { content, reasoning } = extractChoiceText(data?.choices?.[0]);
  if (out && reasoning) out.reasoning = (out.reasoning || "") + reasoning;
  if (out && !content && reasoning) out.fallbackToReasoning = true;
  return (content || reasoning || "").trim();
}

async function chatAnthropic(apiKey, model, messages, signal, out = null) {
  if (!apiKey) throw new Error("Anthropic API key not set (open Options).");
  const { system, rest } = splitSystem(messages);
  const body = {
    model,
    max_tokens: 2048,
    messages: rest.map((m) => {
      if (!Array.isArray(m.content))
        return { role: m.role, content: m.content };
      const blocks = [];
      for (const p of m.content) {
        if (p.type === "text") blocks.push({ type: "text", text: p.text });
        else if (p.type === "image_url") {
          const parsed = parseDataUrl(p.image_url?.url);
          if (parsed) {
            blocks.push({
              type: "image",
              source: {
                type: "base64",
                media_type: parsed.mime,
                data: parsed.data,
              },
            });
          }
        }
      }
      return {
        role: m.role,
        content: blocks.length ? blocks : textFromContent(m.content),
      };
    }),
  };
  if (system) body.system = system;
  const data = await request("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body,
    signal,
  });
  collectUsage(out, data?.usage);
  const blocks = data?.content || [];
  return blocks
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
}

async function chatOllama(base, model, messages, signal, out = null) {
  const ollamaMsgs = messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      if (Array.isArray(m.content)) {
        const text = textFromContent(m.content);
        const msg = { role: m.role, content: text };
        const images = extractAllImageDataUrls(m.content)
          .map((u) => parseDataUrl(u)?.data)
          .filter(Boolean);
        if (images.length) msg.images = images;
        return msg;
      }
      return { role: m.role, content: m.content };
    });
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const body = { model, messages: ollamaMsgs, stream: false };
  if (system) body.system = system;
  const data = await request(`${base}/api/chat`, { body, signal });
  collectUsage(out, {
    prompt_eval_count: data?.prompt_eval_count,
    eval_count: data?.eval_count,
  });
  return (data?.message?.content || "").trim();
}

const STREAMING_PROVIDERS = new Set([
  "gemini",
  "openai",
  "openrouter",
  "opencode",
  "custom",
  "fastvlm",
]);

export function supportsStreaming(provider) {
  return STREAMING_PROVIDERS.has(provider);
}

/// Pulls `{ content, reasoning }` out of an OpenAI-style choice object,
/// covering plain, delta, and reasoning-model shapes
/// (`reasoning_content` for Qwen/DeepSeek via Kilo/OpenRouter, `reasoning`
/// for others). Gateways like Kilo's free tier route to reasoning models
/// that stream thinking with an empty `content`.
export function extractChoiceText(choice) {
  const src = choice?.delta || choice?.message || {};
  const str = (v) => (typeof v === "string" ? v : "");
  const content = str(src.content);
  const reasoning =
    str(src.reasoning_content) ||
    str(src.reasoning) ||
    (Array.isArray(src.reasoning_details)
      ? src.reasoning_details.map((d) => str(d.text) || str(d.content)).join("")
      : "");
  return { content, reasoning };
}

/// Normalizes token-usage shapes to `{ prompt, completion, total }`.
/// Covers OpenAI (`prompt_tokens`), Anthropic (`input_tokens`), Gemini
/// (`promptTokenCount`), and Ollama (`prompt_eval_count`).
export function normalizeUsage(u) {
  if (!u || typeof u !== "object") return null;
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
  const prompt =
    num(u.prompt_tokens) ||
    num(u.input_tokens) ||
    num(u.promptTokenCount) ||
    num(u.prompt_eval_count);
  const completion =
    num(u.completion_tokens) ||
    num(u.output_tokens) ||
    num(u.candidatesTokenCount) ||
    num(u.eval_count);
  const total =
    num(u.total_tokens) || num(u.totalTokens) || prompt + completion;
  if (!prompt && !completion && !total) return null;
  return { prompt, completion, total };
}

/// Merges a usage payload into an `out` collector (`chat`/`chatStream`).
function collectUsage(out, usage) {
  if (!out) return;
  const n = normalizeUsage(usage);
  if (!n) return;
  out.usage = out.usage || { prompt: 0, completion: 0, total: 0 };
  out.usage.prompt += n.prompt;
  out.usage.completion += n.completion;
  out.usage.total += n.total;
}

/// Raises when a decoded SSE/JSON payload carries a gateway error object
/// (some gateways answer 200 + `{ error: ... }` instead of a status code).
export function throwIfPayloadError(json, status = 200) {
  const err = json?.error;
  if (err) {
    const msg =
      typeof err === "string"
        ? err
        : err.message || JSON.stringify(err).slice(0, 300);
    throw new Error(`${status} gateway error: ${msg}`.trim());
  }
}

/// Parses an SSE byte stream and invokes `onToken` for each text delta.
/// Reasoning deltas accumulate into `sink.reasoning` (not emitted, so they
/// can't corrupt Agent JSON). Throws on gateway error chunks.
/// Returns the number of content tokens emitted.
async function readOpenAiSse(res, onToken, signal, sink = null) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let count = 0;
  const emit = (t) => {
    if (t) {
      count++;
      onToken(t);
    }
  };
  const handleData = (data) => {
    if (data === "[DONE]") return "done";
    const json = JSON.parse(data);
    throwIfPayloadError(json);
    if (json.usage && sink) {
      sink.usage = sink.usage || { prompt: 0, completion: 0, total: 0 };
      const n = normalizeUsage(json.usage);
      if (n) {
        sink.usage.prompt += n.prompt;
        sink.usage.completion += n.completion;
        sink.usage.total += n.total;
      }
    }
    const { content, reasoning } = extractChoiceText(json.choices?.[0]);
    if (content) emit(content);
    else if (reasoning && sink) sink.reasoning += reasoning;
    return "ok";
  };
  while (true) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop() || "";
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      try {
        if (handleData(data) === "done") return count;
      } catch (e) {
        // Gateway error chunks must surface, malformed ones are skipped.
        if (e && /gateway error/.test(e.message || "")) throw e;
      }
    }
  }
  // Trailing buffered line without a newline terminator.
  const tail = buffer.trim();
  if (tail.startsWith("data:")) {
    const data = tail.slice(5).trim();
    if (data && data !== "[DONE]") {
      try {
        handleData(data);
      } catch (e) {
        if (e && /gateway error/.test(e.message || "")) throw e;
      }
    }
  }
  return count;
}

async function readGeminiSse(res, onToken, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let count = 0;
  while (true) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop() || "";
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      try {
        const json = JSON.parse(data);
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          count++;
          onToken(text);
        }
      } catch (_) {
        // skip malformed SSE chunks
      }
    }
  }
  return count;
}

async function streamOpenAiCompatible(
  url,
  apiKey,
  model,
  messages,
  signal,
  onToken,
  extraHeaders = {},
  out = null,
) {
  const headers = {
    "Content-Type": "application/json",
    ...extraHeaders,
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const post = (withTemp) =>
    fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages,
        ...(withTemp ? { temperature: 0.3 } : {}),
        stream: true,
        // Ask for token usage in the terminal chunk (OpenAI, Kilo, OpenRouter).
        stream_options: { include_usage: true },
      }),
      signal,
    });
  let res = await post(true);
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    if (res.status === 400 && isTemperatureError(detail)) {
      // Reasoning models (o-series, gpt-5, some Qwen) reject temperature.
      console.warn(
        `[involvex] ${url} rejected temperature, retrying without it`,
      );
      res = await post(false);
      if (!res.ok) {
        const d2 = await res.text().catch(() => "");
        throw new Error(`${res.status} ${res.statusText} ${d2}`.trim());
      }
    } else {
      throw new Error(`${res.status} ${res.statusText} ${detail}`.trim());
    }
  }
  const contentType = (res.headers?.get?.("content-type") || "").toLowerCase();
  if (
    contentType.includes("application/json") &&
    !contentType.includes("event-stream")
  ) {
    // Server ignored stream:true and returned a single JSON payload
    // (e.g. scripts/fastvlm-bridge.py, some LM Studio / Ollama-compat builds).
    const text = await res.text().catch(() => "");
    try {
      const json = JSON.parse(text);
      throwIfPayloadError(json, res.status);
      collectUsage(out, json.usage);
      const { content, reasoning } = extractChoiceText(json.choices?.[0]);
      const body_text = content || json?.content || "";
      if (typeof body_text === "string" && body_text) {
        onToken(body_text);
        if (out && reasoning) out.reasoning = (out.reasoning || "") + reasoning;
        return out || { reasoning: "" };
      }
      // Reasoning-only reply (Kilo free-tier routing) — surface it rather
      // than returning silence.
      if (reasoning) {
        onToken(reasoning);
        if (out) {
          out.reasoning = (out.reasoning || "") + reasoning;
          out.fallbackToReasoning = true;
        }
        return out || { reasoning: "", fallbackToReasoning: true };
      }
      return out || { reasoning: "" };
    } catch (e) {
      if (e && /gateway error/.test(e.message || "")) throw e;
      throw new Error(
        `[non-sse 200] ${res.status} ${res.statusText} ${text.slice(0, 300).trim()}`,
      );
    }
  }
  // `out` doubles as the SSE sink: reasoning deltas and usage accumulate
  // on it directly, so callers read one object for both stream and JSON paths.
  const sink = out || { reasoning: "" };
  sink.reasoning = sink.reasoning || "";
  await readOpenAiSse(res, onToken, signal, sink);
  if (out && sink !== out) {
    out.reasoning = (out.reasoning || "") + (sink.reasoning || "");
    collectUsage(out, sink.usage);
  }
  return sink;
}

/// Reasoning models reject non-default temperatures (400). Detect that case
/// so callers can retry without the parameter.
export function isTemperatureError(detail) {
  return /temperature|unsupported.*(parameter|value)|reasoning/i.test(
    String(detail || ""),
  );
}

async function streamGemini(apiKey, model, messages, signal, onToken) {
  if (!apiKey) throw new Error("Gemini API key not set (open Options).");
  const { system, rest } = splitSystem(messages);
  const contents = rest.map((m) => {
    const role = m.role === "assistant" ? "model" : "user";
    if (Array.isArray(m.content)) {
      const parts = [];
      const text = textFromContent(m.content);
      if (text) parts.push({ text });
      for (const url of extractAllImageDataUrls(m.content)) {
        const parsed = parseDataUrl(url);
        if (parsed)
          parts.push({
            inline_data: { mime_type: parsed.mime, data: parsed.data },
          });
      }
      return { role, parts: parts.length ? parts : [{ text: "" }] };
    }
    return { role, parts: [{ text: m.content }] };
  });
  const body = { contents };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText} ${detail}`.trim());
  }
  await readGeminiSse(res, onToken, signal);
}

/// Like `chat`, but calls `onToken(chunk)` as text arrives. Returns the full reply.
///
/// Optional `out` collects side-channel data without polluting the answer:
/// `out.reasoning` (model thinking, never streamed as content),
/// `out.usage` (`{ prompt, completion, total }` when the server reports it),
/// `out.fallbackToReasoning` (true when the reply IS reasoning because
/// content was empty),
/// `out.aborted` (true when the optional `signal` cancelled the stream).
///
/// Optional `signal` lets the caller stop generation (panel Stop). On user
/// abort, any tokens already received are returned instead of throwing.
export async function chatStream(
  settings,
  messages,
  onToken,
  out = null,
  signal = null,
) {
  const provider = settings.provider;
  const cfg = settings[provider] || {};
  const model = cfg.model || PROVIDERS[provider]?.defaultModel;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const unlink = linkAbortSignal(controller, signal);
  let full = "";
  const streamOut = { reasoning: "", usage: null };
  const emit = (chunk) => {
    full += chunk;
    onToken(chunk);
  };
  const mergeStreamOut = () => {
    const reasoning = streamOut.reasoning.trim();
    if (!out) return reasoning;
    if (reasoning) out.reasoning = (out.reasoning || "") + reasoning;
    if (streamOut.usage) {
      out.usage = out.usage || { prompt: 0, completion: 0, total: 0 };
      out.usage.prompt += streamOut.usage.prompt || 0;
      out.usage.completion += streamOut.usage.completion || 0;
      out.usage.total += streamOut.usage.total || 0;
    }
    return reasoning;
  };
  // Reasoning-only replies (Kilo free-tier routing etc.) accumulate on
  // streamOut; used as a last-resort answer instead of silence.
  const runStream = async (promise) => {
    const sink = await promise;
    if (sink && sink.reasoning) streamOut.reasoning += sink.reasoning;
    if (sink && sink.usage) {
      streamOut.usage = streamOut.usage || {
        prompt: 0,
        completion: 0,
        total: 0,
      };
      streamOut.usage.prompt += sink.usage.prompt || 0;
      streamOut.usage.completion += sink.usage.completion || 0;
      streamOut.usage.total += sink.usage.total || 0;
    }
    if (sink && sink.fallbackToReasoning) streamOut.fallbackToReasoning = true;
  };
  try {
    switch (provider) {
      case "gemini":
        await streamGemini(
          cfg.apiKey,
          model,
          messages,
          controller.signal,
          emit,
        );
        break;
      case "openai":
        await runStream(
          streamOpenAiCompatible(
            "https://api.openai.com/v1/chat/completions",
            cfg.apiKey,
            model,
            messages,
            controller.signal,
            emit,
          ),
        );
        break;
      case "openrouter":
        await runStream(
          streamOpenAiCompatible(
            `${baseUrlFor("openrouter", cfg)}/chat/completions`,
            cfg.apiKey,
            model,
            messages,
            controller.signal,
            emit,
            {
              "HTTP-Referer": "https://involvex.browser",
              "X-Title": "Involvex AI",
            },
          ),
        );
        break;
      case "opencode":
        await runStream(
          streamOpenAiCompatible(
            `${baseUrlFor("opencode", cfg)}/chat/completions`,
            cfg.apiKey,
            model,
            messages,
            controller.signal,
            emit,
          ),
        );
        break;
      case "custom":
        await runStream(
          streamOpenAiCompatible(
            `${baseUrlFor("custom", cfg)}/chat/completions`,
            cfg.apiKey,
            model,
            messages,
            controller.signal,
            emit,
          ),
        );
        break;
      case "fastvlm":
        await runStream(
          streamOpenAiCompatible(
            `${baseUrlFor("fastvlm", cfg)}/chat/completions`,
            cfg.apiKey,
            model,
            messages,
            controller.signal,
            emit,
          ),
        );
        break;
      default:
        // Non-streaming providers fill streamOut; merged into `out` below.
        full = await chat(settings, messages, streamOut, signal);
        if (full) onToken(full);
    }
    const reasoning = mergeStreamOut();
    if (!full && reasoning) {
      // Reasoning-only reply (Kilo free-tier routing etc.): the model sent
      // thinking with an empty content field. Surface it instead of silence.
      console.warn(
        `[involvex] ${provider}/${model} returned reasoning-only output, using it as the reply`,
      );
      full = reasoning;
      if (out) out.fallbackToReasoning = true;
      onToken(full);
    }
    // Skip non-stream fallback when the caller stopped generation.
    if (!full && !signal?.aborted) {
      // Streaming servers that ignore stream:true yield zero SSE tokens
      // (plain JSON 200 or empty body). Fall back to a single-shot request
      // so Agent mode still gets a usable `raw` instead of "" -> parse error.
      console.warn(
        `[involvex] chatStream got 0 tokens for ${provider}, retrying non-stream chat()`,
      );
      const retryOut = {};
      full = await chat(settings, messages, retryOut, signal);
      if (retryOut.reasoning && out) {
        out.reasoning = (out.reasoning || "") + retryOut.reasoning;
        if (!full && retryOut.fallbackToReasoning)
          out.fallbackToReasoning = true;
      }
      if (retryOut.usage && out) {
        out.usage = out.usage || { prompt: 0, completion: 0, total: 0 };
        out.usage.prompt += retryOut.usage.prompt || 0;
        out.usage.completion += retryOut.usage.completion || 0;
        out.usage.total += retryOut.usage.total || 0;
      }
      if (full) onToken(full);
    }
    if (signal?.aborted && out) out.aborted = true;
    return full.trim();
  } catch (e) {
    // User Stop: keep whatever streamed so far (empty is fine — panel handles it).
    if (signal?.aborted) {
      mergeStreamOut();
      if (out) out.aborted = true;
      return full.trim();
    }
    // Transport flake before any tokens: fall back to non-stream chat with backoff (#44).
    if (!full && isRetryableError(e)) {
      console.warn(
        `[involvex] chatStream transport error for ${provider}; falling back to chat() with backoff: ${String(e.message || e)}`,
      );
      const retryOut = {};
      full = await chat(settings, messages, retryOut, signal);
      if (retryOut.reasoning && out) {
        out.reasoning = (out.reasoning || "") + retryOut.reasoning;
        if (!full && retryOut.fallbackToReasoning)
          out.fallbackToReasoning = true;
      }
      if (retryOut.usage && out) {
        out.usage = out.usage || { prompt: 0, completion: 0, total: 0 };
        out.usage.prompt += retryOut.usage.prompt || 0;
        out.usage.completion += retryOut.usage.completion || 0;
        out.usage.total += retryOut.usage.total || 0;
      }
      if (full) onToken(full);
      return full.trim();
    }
    throw e;
  } finally {
    clearTimeout(timer);
    unlink();
  }
}
