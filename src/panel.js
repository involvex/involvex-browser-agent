import {
  PROVIDERS,
  providerSupportsVision,
  chat,
  chatStream,
  supportsStreaming,
  getModelPricing,
  isAbortError,
} from "./providers.js";
import {
  saveSession,
  searchSessions,
  getSession,
  deleteSession,
  clearSessions,
} from "./sessions.js";
import {
  DEFAULT_PROMPTS,
  AGENT_RECIPES,
  SLASH_COMMANDS,
  parseSlashCommand,
} from "./prompts.js";
import { logError } from "./errorlog.js";
import { extractPdfText } from "./pdf.js";

const messagesEl = document.getElementById("messages");
const emptyEl = document.getElementById("empty");
const inputEl = document.getElementById("input");
const formEl = document.getElementById("composer");
const sendBtn = document.getElementById("send");
const stopBtn = document.getElementById("stop");
const agentToggle = document.getElementById("agentToggle");
const settingsBtn = document.getElementById("settingsBtn");
const exportBtn = document.getElementById("exportBtn");
const newBtn = document.getElementById("newBtn");
const historyBtn = document.getElementById("historyBtn");
const toastEl = document.getElementById("toast");
const historyPanel = document.getElementById("historyPanel");
const historyBackdrop = document.getElementById("historyBackdrop");
const historyList = document.getElementById("historyList");
const historySearch = document.getElementById("historySearch");
const historyClose = document.getElementById("historyClose");
const historyClear = document.getElementById("historyClear");
const findBar = document.getElementById("findBar");
const findInput = document.getElementById("findInput");
const findCount = document.getElementById("findCount");
const findPrev = document.getElementById("findPrev");
const findNext = document.getElementById("findNext");
const findClose = document.getElementById("findClose");
const providerLine = document.getElementById("providerLine");
const providerSelect = document.getElementById("providerSelect");
const modelSelect = document.getElementById("modelSelect");
const ragToggle = document.getElementById("ragToggle");
const contextSelect = document.getElementById("contextSection");
const visionToggle = document.getElementById("visionToggle");
const visionWrap = document.getElementById("visionWrap");
const agentBar = document.getElementById("agentBar");
const agentBarLabel = document.getElementById("agentBarLabel");
const agentPauseBtn = document.getElementById("agentPause");
const agentCancelBtn = document.getElementById("agentCancel");
const confirmBanner = document.getElementById("confirmBanner");
const confirmDetail = document.getElementById("confirmDetail");
const confirmOk = document.getElementById("confirmOk");
const confirmDeny = document.getElementById("confirmDeny");
const attachBtn = document.getElementById("attachBtn");
const attachInput = document.getElementById("attachInput");
const attachPreview = document.getElementById("attachPreview");
const attachThumb = document.getElementById("attachThumb");
const attachName = document.getElementById("attachName");
const attachRemove = document.getElementById("attachRemove");

/// Pending attachment (#47 image, #48 PDF):
/// { kind: "image", dataUrl, name } | { kind: "pdf", text, name } | null.
/// Never persisted to sessions/storage (dataURLs / long text blow the quota).
let pendingAttachment = null;
const ATTACH_MAX_EDGE = 1280;
const ATTACH_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ATTACH_MAX_PDF_BYTES = 10 * 1024 * 1024;

function clearAttachment() {
  pendingAttachment = null;
  if (attachInput) attachInput.value = "";
  if (attachPreview) attachPreview.hidden = true;
  if (attachThumb) {
    attachThumb.hidden = false;
    attachThumb.removeAttribute("src");
  }
}

/// Downscale + re-encode to JPEG dataURL (mirrors background polishScreenshot).
async function processAttachedImage(file) {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > ATTACH_MAX_EDGE ? ATTACH_MAX_EDGE / longest : 1;
  const dw = Math.max(1, Math.round(bitmap.width * scale));
  const dh = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, dw, dh);
  bitmap.close();
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.72),
  );
  if (!blob) throw new Error("Could not process image.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read image."));
    reader.readAsDataURL(blob);
  });
}

const history = [];
let busy = false;
let pinnedIds = new Set();
let statusEl = null;
let pageContentCache = null; // cached {text, url, timestamp}
const PAGE_CACHE_TTL = 10 * 60 * 1000; // 10 minutes TTL
const MAX_HISTORY_MESSAGES = 50; // keep last N messages to manage memory
const VISIBLE_MESSAGE_BUFFER = 5; // render this many messages above/below viewport
let messageHeights = new Map(); // cache message element heights
let streamEl = null;
let streamText = "";
let targetTabId = null;
let currentSessionId = null;
let sessionCreatedAt = null;
let toastTimer = null;
let activeAgentPort = null;
let agentPaused = false;
/// AbortController for in-flight Ask chat/chatStream (#39 Stop).
let askAbortController = null;
let pendingConfirmId = null;
let agentPolicyNote = "";
let agentCanContinue = false;
let agentContinueStateKey = null;
let sessionUsage = { prompt: 0, completion: 0, total: 0, cost: 0 };
let pricingCacheKey = "";
let pricingCacheVal = undefined;

function fmtTokens(n) {
  n = Math.round(n || 0);
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return `${n}`;
}

function resetUsageMeter() {
  sessionUsage = { prompt: 0, completion: 0, total: 0, cost: 0 };
  updateUsageMeter();
}

function updateUsageMeter() {
  const meter = document.getElementById("usageMeter");
  if (!meter) return;
  const { prompt, completion, total, cost } = sessionUsage;
  if (!total && !cost) {
    meter.textContent = "";
    meter.hidden = true;
    return;
  }
  meter.hidden = false;
  let text = `↑${fmtTokens(prompt)} ↓${fmtTokens(completion)}`;
  if (cost > 0)
    text += ` · ~$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(3)}`;
  meter.textContent = text;
  meter.title = `Session tokens — in: ${prompt}, out: ${completion}, total: ${total}${cost > 0 ? `, est. cost $${cost.toFixed(4)}` : ""}`;
}

/// Adds `usage` (+ optional pricing-derived cost) to the session meter.
async function trackUsage(settings, usage) {
  if (!usage || (!usage.prompt && !usage.completion && !usage.total)) return;
  sessionUsage.prompt += usage.prompt || 0;
  sessionUsage.completion += usage.completion || 0;
  sessionUsage.total += usage.total || 0;
  try {
    const cfg = settings[settings.provider] || {};
    const key = `${settings.provider}|${cfg.model || ""}`;
    if (pricingCacheKey !== key) {
      pricingCacheKey = key;
      pricingCacheVal = await getModelPricing(settings);
    }
    if (pricingCacheVal) {
      sessionUsage.cost +=
        (usage.prompt || 0) * pricingCacheVal.prompt +
        (usage.completion || 0) * pricingCacheVal.completion;
    }
  } catch (_) {
    // pricing is best-effort; tokens still tracked
  }
  updateUsageMeter();
}

function renderThinkingBlock(reasoning) {
  const details = document.createElement("details");
  details.className = "thinking-toggle";
  const summary = document.createElement("summary");
  summary.textContent = "Thought — click to expand";
  details.appendChild(summary);
  const pre = document.createElement("pre");
  pre.className = "thinking-text";
  pre.textContent = reasoning;
  details.appendChild(pre);
  return details;
}

/// True when `reasoning` is worth showing separately from `answer`
/// (skips duplicates when the answer IS the reasoning fallback).
function shouldShowThinking(reasoning, answer) {
  if (!reasoning || !reasoning.trim()) return false;
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  const r = norm(reasoning);
  const a = norm(answer);
  if (!r || !a) return false;
  if (r === a) return false;
  if (a.includes(r.slice(0, 120)) && r.length < 400) return false;
  return true;
}

function escapeHtml(s) {
  return s.replace(/&/g, "&").replace(/</g, "<").replace(/>/g, ">");
}

function renderRawBlock(raw, cssClass = "agent-debug-raw") {
  const details = document.createElement("details");
  details.className = "raw-toggle";
  const summary = document.createElement("summary");
  summary.textContent = `</> Raw output — click to expand`;
  details.appendChild(summary);
  const pre = document.createElement("pre");
  pre.className = cssClass;
  pre.textContent = raw || "(empty)";
  details.appendChild(pre);
  return details;
}

function showToast(text, ms = 2800) {
  if (!toastEl) return;
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, ms);
}

function setOverlayVisible(el, visible) {
  if (!el) return;
  el.hidden = !visible;
}

/// Renders a small, safe subset of markdown to HTML.
function renderMarkdown(src) {
  const blocks = src.split(/```/);
  let html = "";
  blocks.forEach((block, idx) => {
    if (idx % 2 === 1) {
      const nl = block.indexOf("\n");
      const code = nl >= 0 ? block.slice(nl + 1) : block;
      html += `<pre><button type="button" class="copy-code-btn" title="Copy code">Copy</button><code>${escapeHtml(code)}</code></pre>`;
      return;
    }
    let t = escapeHtml(block);
    t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    t = t.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener">$1</a>',
    );
    const lines = t.split("\n");
    let out = "";
    let inList = false;
    for (const line of lines) {
      const li = line.match(/^\s*[-*]\s+(.*)$/);
      if (li) {
        if (!inList) {
          out += "<ul>";
          inList = true;
        }
        out += `<li>${li[1]}</li>`;
      } else {
        if (inList) {
          out += "</ul>";
          inList = false;
        }
        if (line.trim()) out += `<p>${line}</p>`;
      }
    }
    if (inList) out += "</ul>";
    html += out;
  });
  return html;
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function getMessageHeight(el) {
  if (!el) return 0;
  const cached = messageHeights.get(el.id || el.dataset.id);
  if (cached !== undefined) return cached;
  const height = el.offsetHeight || 36; // fallback default height
  messageHeights.set(el.id || el.dataset.id, height);
  return height;
}

function renderVisibleMessages() {
  if (!messagesEl) return;
  const viewportHeight = messagesEl.clientHeight;
  const scrollTop = messagesEl.scrollTop;
  const scrollBottom = scrollTop + viewportHeight;

  // Calculate total height of all message elements
  let totalHeight = 0;
  const visibleEls = [];
  const hiddenEls = [];

  // Get all message elements
  const allMsgs = messagesEl.querySelectorAll(".msg:not(.hidden)");

  // First pass: calculate heights and determine which are visible
  allMsgs.forEach((el, idx) => {
    const height = getMessageHeight(el);
    totalHeight += height;

    // Check if this message is in the visible range (with buffer)
    const messageTop = totalHeight - height;
    const messageBottom = totalHeight;

    if (
      messageBottom > scrollTop &&
      messageTop < scrollBottom + VISIBLE_MESSAGE_BUFFER * 36
    ) {
      // Visible (with buffer)
      el.classList.remove("hidden");
      visibleEls.push(el);
    } else {
      // Hidden
      el.classList.add("hidden");
      hiddenEls.push(el);
    }
  });

  // Add "Load older" indicator if there are more messages beyond what's visible
  const allMessages = history.length;
  const renderedCount = visibleEls.length;
  const loadMoreEl = messagesEl.querySelector(".load-older");

  if (renderedCount < allMessages && !loadMoreEl) {
    // There are more messages than visible - add load more indicator
    const lastVisible = visibleEls[visibleEls.length - 1];
    if (lastVisible) {
      const loadDiv = document.createElement("div");
      loadDiv.className = "load-older";
      loadDiv.textContent = `Show older messages (${allMessages - renderedCount} more)`;
      loadDiv.addEventListener("click", () => {
        // Show all messages by removing hidden class
        messagesEl.querySelectorAll(".msg.hidden").forEach((el) => {
          void el.classList.remove("hidden");
        });
        scrollToBottom();
        if (loadMoreEl) loadMoreEl.remove();
      });
      messagesEl.insertBefore(loadDiv, lastVisible.nextSibling);
    }
  } else if (allMessages <= renderedCount && loadMoreEl) {
    // No more older messages to load - remove indicator
    if (loadMoreEl) loadMoreEl.remove();
  }
}

function addMessage(role, text, kind) {
  if (emptyEl && emptyEl.parentNode) emptyEl.remove();
  const el = renderMessageWithRegenerate(role, text, kind);
  // Assign id for height caching
  el.dataset.id = `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  messageHeights.set(el.dataset.id, 0); // will be calculated on first render
  messagesEl.appendChild(el);
  // Immediately render visible messages
  renderVisibleMessages();
  scrollToBottom();
  return el;
}

function clearRegenerateButtons() {
  messagesEl.querySelectorAll(".msg-actions").forEach((node) => {
    void node.remove();
  });
}

function attachRegenerate(msgEl) {
  clearRegenerateButtons();
  if (!msgEl || !msgEl.classList.contains("assistant")) return;
  if (msgEl.classList.contains("step") || msgEl.classList.contains("error")) {
    return;
  }
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "regen-btn";
  btn.textContent = "Regenerate";
  btn.title = "Regenerate this response";
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    regenerate();
  });
  actions.appendChild(btn);
  msgEl.appendChild(actions);
}

function renderMessageWithRegenerate(role, text, kind) {
  const el = document.createElement("div");
  el.className = `msg ${kind || role}`;
  if (role === "assistant" && kind !== "step" && kind !== "error") {
    el.innerHTML = renderMarkdown(text);
    attachCopyCodeButtons(el);
  } else {
    el.textContent = text;
  }
  attachRegenerate(el);
  attachPinButton(el);
  return el;
}

/// Wire Copy buttons on fenced code blocks (#40). Safe if clipboard is blocked.
function attachCopyCodeButtons(root) {
  if (!root) return;
  root.querySelectorAll("pre").forEach((pre) => {
    let btn = pre.querySelector(".copy-code-btn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-code-btn";
      btn.title = "Copy code";
      btn.textContent = "Copy";
      pre.insertBefore(btn, pre.firstChild);
    }
    if (btn.dataset.wired) return;
    btn.dataset.wired = "1";
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const codeEl = pre.querySelector("code");
      const text = codeEl ? codeEl.textContent : pre.textContent;
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error("clipboard unavailable");
        }
        await navigator.clipboard.writeText(text || "");
        btn.textContent = "Copied";
        setTimeout(() => {
          btn.textContent = "Copy";
        }, 1500);
      } catch (_) {
        showToast("Could not copy to clipboard");
      }
    });
  });
}

function attachPinButton(msgEl) {
  if (
    !msgEl ||
    msgEl.classList.contains("step") ||
    msgEl.classList.contains("error")
  )
    return;
  const alreadyPinned = pinnedIds.has(msgEl.dataset?.id || "");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pin-btn";
  btn.title = alreadyPinned ? "Unpin this message" : "Pin this message";
  btn.innerHTML = alreadyPinned ? "★" : "📌";
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (alreadyPinned) {
      pinnedIds.delete(msgEl.dataset.id || "");
      btn.innerHTML = "📌";
      btn.title = "Pin this message";
    } else {
      pinnedIds.add(msgEl.dataset.id || Date.now());
      btn.innerHTML = "★";
      btn.title = "Unpin this message";
    }
    savePinnedIds();
    renderPinnedSection();
  });
  // Insert pin button after the message content, before regenerate actions
  const actions = msgEl.querySelector(".msg-actions");
  if (actions) {
    // Pin button goes before regenerate
    msgEl.insertBefore(btn, actions);
  } else {
    // No regenerate — pin goes at end of message
    msgEl.lastChild?.after(btn);
    // or append if no children
    if (!msgEl.lastChild) msgEl.appendChild(btn);
  }
}

function savePinnedIds() {
  try {
    localStorage.setItem(
      "involvex-pinned-ids",
      JSON.stringify(Array.from(pinnedIds)),
    );
  } catch (_) {
    // localStorage full or blocked — silently persist what we can
  }
}

function loadPinnedIds() {
  try {
    const stored = localStorage.getItem("involvex-pinned-ids");
    if (stored) pinnedIds = new Set(JSON.parse(stored));
  } catch (_) {
    pinnedIds = new Set();
  }
}

function renderPinnedSection() {
  const count = pinnedIds.size;
  const countEl = document.getElementById("pinnedBarCount");
  if (countEl) countEl.textContent = count;
  const pinnedBar = document.getElementById("pinnedBar");
  if (pinnedBar) pinnedBar.hidden = !count;
}

function setStatus(text) {
  if (!statusEl) {
    statusEl = document.createElement("div");
    statusEl.className = "msg status";
    messagesEl.appendChild(statusEl);
  }
  statusEl.innerHTML = `<span class="blink">${escapeHtml(text)}</span>`;
  scrollToBottom();
}

function clearStatus() {
  if (statusEl) {
    statusEl.remove();
    statusEl = null;
  }
}

/// `opts.mode`: `"ask"` shows Stop in place of Send; Agent keeps its bar Cancel.
function setBusy(v, opts = {}) {
  busy = v;
  inputEl.disabled = v;
  const askBusy = v && opts.mode === "ask";
  if (stopBtn) stopBtn.hidden = !askBusy;
  if (sendBtn) {
    sendBtn.hidden = askBusy;
    sendBtn.disabled = v;
  }
  if (!v) {
    hideAgentBar();
    hideConfirm();
    activeAgentPort = null;
    agentPaused = false;
    askAbortController = null;
    if (stopBtn) stopBtn.hidden = true;
    if (sendBtn) sendBtn.hidden = false;
  }
}

function showAgentBar(text) {
  if (!agentBar) return;
  agentBar.hidden = false;
  agentBarLabel.textContent = text || "Agent running";
  agentPauseBtn.textContent = agentPaused ? "Resume" : "Pause";
}

function hideAgentBar() {
  if (agentBar) agentBar.hidden = true;
}

function hideConfirm() {
  if (confirmBanner) confirmBanner.hidden = true;
  pendingConfirmId = null;
}

function showConfirm(id, detail) {
  pendingConfirmId = id;
  confirmDetail.textContent = detail || "Allow this agent action?";
  confirmBanner.hidden = false;
}

function replyConfirm(ok) {
  if (!activeAgentPort || !pendingConfirmId) return;
  activeAgentPort.postMessage({
    type: "confirm_response",
    id: pendingConfirmId,
    ok,
  });
  hideConfirm();
}

function makeMessageId(role) {
  return `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function finishAssistant(text, raw, reasoning) {
  clearStatus();
  let el;
  if (streamEl) {
    streamEl.classList.remove("streaming");
    streamEl.innerHTML = renderMarkdown(text);
    attachCopyCodeButtons(streamEl);
    el = streamEl;
    streamEl = null;
    streamText = "";
  } else {
    el = addMessage("assistant", text);
  }
  if (shouldShowThinking(reasoning, text)) {
    el.insertBefore(renderThinkingBlock(reasoning), el.firstChild);
  }
  const id = makeMessageId("msg");
  history.push({ role: "assistant", content: text, id, raw: raw || text });
  if (history.length > MAX_HISTORY_MESSAGES) {
    history.splice(0, history.length - MAX_HISTORY_MESSAGES);
  }
  if (raw) {
    el.appendChild(renderRawBlock(raw, "assistant-raw"));
  }
  attachRegenerate(el);
  attachPinButton(el);
  persistSession();
}

function handlePortMessage(m, port) {
  if (m.event === "agent_start") {
    showAgentBar("Agent running");
  } else if (m.event === "status") {
    setStatus(m.text);
    if (agentBar && !agentBar.hidden) {
      agentBarLabel.textContent = m.text || "Agent running";
    }
  } else if (m.event === "stream_start") {
    clearStatus();
    if (emptyEl && emptyEl.parentNode) emptyEl.remove();
    streamEl = document.createElement("div");
    streamEl.className = "msg assistant streaming";
    messagesEl.appendChild(streamEl);
    scrollToBottom();
  } else if (m.event === "stream_end") {
    if (streamEl) streamEl.classList.remove("streaming");
  } else if (m.event === "token") {
    streamText += m.text || "";
    if (streamEl) {
      streamEl.textContent = streamText;
      scrollToBottom();
    }
  } else if (m.event === "step") {
    clearStatus();
    if (streamEl) {
      streamEl.remove();
      streamEl = null;
      streamText = "";
    }
    const args =
      m.args && Object.keys(m.args).length ? " " + JSON.stringify(m.args) : "";
    const n = m.step != null ? `${m.step}/${m.total || "?"} ` : "";
    addMessage("assistant", `▸ ${n}${m.action}${args}`, "step");
    if (m.thought) setStatus(m.thought);
    showAgentBar(`Step ${m.step || "?"} · ${m.action}`);
  } else if (m.event === "step_result") {
    if (m.ok === false) {
      addMessage("assistant", `▸ ${m.action} failed`, "step");
    }
  } else if (m.event === "confirm") {
    showConfirm(m.id, m.detail);
    showAgentBar("Waiting for confirmation…");
  } else if (m.event === "assistant") {
    finishAssistant(m.text, m.raw, m.reasoning);
  } else if (m.event === "usage") {
    trackUsage(
      {
        provider: providerSelect.value,
        [providerSelect.value]: { model: modelSelect.value },
      },
      m.usage,
    );
  } else if (m.event === "error") {
    clearStatus();
    hideConfirm();
    addMessage("assistant", `Error: ${m.text}`, "error");
    logError("agent", m.text);
  } else if (m.event === "done") {
    clearStatus();
    hideConfirm();
    setBusy(false);
    port.disconnect();
  } else if (m.event === "step_limit_reached") {
    agentCanContinue = true;
    agentContinueStateKey = m.stateKey;
    // Attach a Continue button to the last assistant message
    const msgs = messagesEl.querySelectorAll(".msg.assistant");
    const lastMsg = msgs[msgs.length - 1];
    if (lastMsg) {
      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "continue-btn";
      btn.textContent = "Continue";
      btn.title = "Continue the agent from where it stopped";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        inputEl.focus();
        inputEl.placeholder = "Type to continue the agent…";
      });
      actions.appendChild(btn);
      lastMsg.appendChild(actions);
    }
  } else if (m.event === "agent_debug") {
    logError(
      `agent/${m.reason || "debug"}`,
      `${m.provider || ""}/${m.model || ""}: ${(m.raw || "").slice(0, 300)}`,
    );
    const details = document.createElement("details");
    details.className = "agent-debug";
    const summary = document.createElement("summary");
    summary.textContent = `Debug: ${m.reason || "raw output"} — click to expand`;
    details.appendChild(summary);
    const pre = document.createElement("pre");
    pre.className = "agent-debug-raw";
    pre.textContent = m.raw || "(empty)";
    details.appendChild(pre);
    messagesEl.appendChild(details);
  }
}

async function sendAsk(text) {
  let prep = null;
  const attachedImage =
    pendingAttachment?.kind === "image" ? pendingAttachment.dataUrl : null;
  const attachedDoc =
    pendingAttachment?.kind === "pdf"
      ? { text: pendingAttachment.text, title: pendingAttachment.name }
      : null;
  askAbortController = new AbortController();
  const signal = askAbortController.signal;
  try {
    setStatus("Loading page context…");
    // Check cache first — if we have recent page text for this tab, use it
    const cachedText = getCachedPageText(targetTabId);
    prep = await chrome.runtime.sendMessage({
      type: "prepareAsk",
      text,
      history: history.slice(0, -1).map((m) => ({
        role: m.role,
        content:
          typeof m.content === "string" ? m.content : String(m.content || ""),
      })),
      tabId: targetTabId,
      vision: visionToggle.checked,
      rag: ragToggle.checked,
      contextSection: contextSelect?.value || "full",
      userImage: attachedImage,
      docText: attachedDoc?.text || null,
      docTitle: attachedDoc?.title || null,
    });
    if (signal.aborted) return;
    if (!prep?.ok) {
      const errText = prep?.error || "Could not prepare request";
      logError("ask/prepare", errText);
      const el = addMessage("assistant", `Error: ${errText}`, "error");
      if (prep?.raw) {
        el.appendChild(renderRawBlock(prep.raw, "error-raw"));
      }
      setBusy(false);
      return;
    }
    if (prep.pageStatus === "restricted") {
      showToast("Page content restricted — summary may be incomplete.", 4000);
    }

    const settings =
      prep.settings || (await chrome.storage.local.get("settings")).settings;
    const s = { ...(settings || { provider: "gemini" }) };
    s.provider = providerSelect.value;
    s[s.provider] = {
      ...(s[s.provider] || {}),
      model: modelSelect.value,
    };

    // If we had cached page text, augment the messages with it
    let pageText = cachedText;
    if (!pageText) {
      pageText = prep.pageText || "";
    }
    // ... rest of function
    let answer;
    const meta = {};
    if (supportsStreaming(s.provider)) {
      clearStatus();
      if (emptyEl && emptyEl.parentNode) emptyEl.remove();
      streamEl = document.createElement("div");
      streamEl.className = "msg assistant streaming";
      messagesEl.appendChild(streamEl);
      scrollToBottom();
      answer = await chatStream(
        s,
        prep.messages,
        (chunk) => {
          streamText += chunk || "";
          if (streamEl) {
            streamEl.textContent = streamText;
            scrollToBottom();
          }
        },
        meta,
        signal,
      );
    } else {
      answer = await chat(s, prep.messages, meta, signal);
    }
    await trackUsage(s, meta.usage);
    if (meta.aborted || signal.aborted) {
      // Keep partial reply; drop the bubble if nothing arrived.
      if (answer && answer.trim()) {
        finishAssistant(answer, answer, meta.reasoning);
      } else if (streamEl) {
        streamEl.remove();
        streamEl = null;
        streamText = "";
      }
    } else if (!answer || !answer.trim()) {
      // Never swallow silence: empty 200s (e.g. reasoning-only gateway
      // replies) become a visible error + log entry instead of an empty bubble.
      const msg = `Empty reply from ${s.provider}/${s[s.provider]?.model || "default"}. The model may need a different model id (try a non-reasoning model), or check Settings → Error log.`;
      logError(
        "ask/empty",
        `${s.provider}/${s[s.provider]?.model || "?"}: empty reply`,
      );
      if (streamEl) {
        streamEl.remove();
        streamEl = null;
        streamText = "";
      }
      addMessage("assistant", `Error: ${msg}`, "error");
    } else {
      finishAssistant(answer, answer, meta.reasoning);
    }
  } catch (e) {
    clearStatus();
    const partial = (streamText || "").trim();
    if (signal.aborted) {
      // User Stop: keep partial reply; drop empty streaming bubble.
      if (partial) {
        finishAssistant(partial, partial);
      } else if (streamEl) {
        streamEl.remove();
        streamEl = null;
        streamText = "";
      }
    } else if (isAbortError(e) && partial) {
      // Timeout mid-stream with tokens already shown — keep them.
      finishAssistant(partial, partial);
    } else {
      const errText = String((e && e.message) || e);
      logError("ask", errText);
      if (streamEl) {
        streamEl.remove();
        streamEl = null;
        streamText = "";
      }
      addMessage("assistant", `Error: ${errText}`, "error");
    }
  } finally {
    // Cache page text from response for future asks on this tab.
    // Skipped when a PDF was attached: prep.pageText is the document text,
    // not the tab's content, and must not pollute the per-tab cache.
    if (prep?.pageText && !attachedDoc) {
      setCachedPageText(targetTabId, prep.pageText);
    }
    clearAttachment();
    setBusy(false);
  }
}

function send(text, opts = {}) {
  if (busy || !text.trim()) return;
  const mode = agentToggle.checked ? "agent" : "ask";
  if (mode === "agent" && pendingAttachment && !opts.regenerate) {
    showToast(
      "Attachments work in Ask mode — turn Agent off to send the file.",
    );
    clearAttachment();
  }
  if (!opts.regenerate) {
    const marker =
      pendingAttachment?.kind === "image"
        ? " 🖼"
        : pendingAttachment?.kind === "pdf"
          ? " 📄"
          : "";
    addMessage("user", text + marker);
    history.push({ role: "user", content: text });
    persistSession();
  }
  clearRegenerateButtons();
  setBusy(true, { mode });
  setStatus("Connecting…");
  streamEl = null;
  streamText = "";

  if (mode === "ask") {
    agentCanContinue = false;
    agentContinueStateKey = null;
    sendAsk(text);
    return;
  }

  // If we have saved agent state, continue the previous task
  if (agentCanContinue && agentContinueStateKey) {
    const stateKey = agentContinueStateKey;
    agentCanContinue = false;
    agentContinueStateKey = null;
    const port = chrome.runtime.connect({ name: "agent" });
    activeAgentPort = port;
    agentPaused = false;
    showAgentBar("Agent continuing…");
    port.onMessage.addListener((m) => handlePortMessage(m, port));
    port.onDisconnect.addListener(() => {
      clearStatus();
      setBusy(false);
    });
    port.postMessage({
      type: "continue",
      stateKey,
      text,
    });
    return;
  }

  // Starting a fresh agent task — clear any stale continue state
  agentCanContinue = false;
  agentContinueStateKey = null;

  const port = chrome.runtime.connect({ name: "agent" });
  activeAgentPort = port;
  agentPaused = false;
  showAgentBar("Agent connecting…");
  port.onMessage.addListener((m) => handlePortMessage(m, port));
  port.onDisconnect.addListener(() => {
    clearStatus();
    setBusy(false);
  });
  port.postMessage({
    type: "chat",
    text,
    mode: "agent",
    tabId: targetTabId,
    history: history.slice(0, -1),
    vision: visionToggle.checked,
    rag: ragToggle.checked,
    contextSection: contextSelect?.value || "full",
  });
}

function regenerate() {
  if (busy || !history.length) return;
  let lastUserIdx = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return;
  const userText = history[lastUserIdx].content;
  history.splice(lastUserIdx + 1);
  messagesEl.innerHTML = "";
  for (let i = 0; i <= lastUserIdx; i++) {
    addMessage(history[i].role, history[i].content);
  }
  send(userText, { regenerate: true });
}

/// Slash-command autocomplete state (#54).
let slashMatches = [];
let slashIdx = 0;
const slashMenu = document.getElementById("slashMenu");

function hideSlashMenu() {
  slashMatches = [];
  slashIdx = 0;
  if (slashMenu) slashMenu.hidden = true;
}

function renderSlashMenu() {
  if (!slashMenu || !slashMatches.length) {
    hideSlashMenu();
    return;
  }
  slashMenu.innerHTML = "";
  slashMatches.forEach((cmd, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "slash-item" + (i === slashIdx ? " active" : "");
    btn.dataset.slash = cmd.name;
    const name = document.createElement("span");
    name.className = "slash-name";
    name.textContent = `/${cmd.name}`;
    const hint = document.createElement("span");
    hint.className = "slash-hint";
    hint.textContent = cmd.hint || "";
    btn.appendChild(name);
    btn.appendChild(hint);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      completeSlashCommand(cmd.name);
    });
    slashMenu.appendChild(btn);
  });
  slashMenu.hidden = false;
}

function updateSlashMenu() {
  const m = inputEl.value.match(/^\/([a-zA-Z]*)$/);
  if (!m) {
    hideSlashMenu();
    return;
  }
  const q = m[1].toLowerCase();
  slashMatches = SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
  slashIdx = 0;
  renderSlashMenu();
}

function completeSlashCommand(name) {
  inputEl.value = `/${name} `;
  inputEl.focus();
  hideSlashMenu();
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + "px";
}

function showSlashHelp() {
  const lines = SLASH_COMMANDS.map((c) => `• \`/${c.name}\` — ${c.hint || ""}`);
  addMessage("assistant", `**Commands**\n\n${lines.join("\n")}`);
}

/// Runs local slash actions (no model call, no tokens).
function runSlashLocal(action) {
  if (action === "new") {
    clearAttachment();
    newChat();
  } else if (action === "export") {
    exportMarkdown();
  } else {
    showSlashHelp();
  }
}

function sendSlashCommand(raw) {
  const parsed = parseSlashCommand(raw);
  if (parsed.kind === "passthrough") {
    send(raw);
    return;
  }
  if (parsed.kind === "local") {
    runSlashLocal(parsed.action);
    return;
  }
  if (parsed.mode) {
    const wantAgent = parsed.mode === "agent";
    if (agentToggle.checked !== wantAgent) {
      agentToggle.checked = wantAgent;
      chrome.storage.local.set({ agentMode: wantAgent });
      agentCanContinue = false;
      agentContinueStateKey = null;
    }
  }
  send(parsed.text);
}

formEl.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = inputEl.value;
  inputEl.value = "";
  inputEl.style.height = "auto";
  hideSlashMenu();
  if (!text.trim()) return;
  if (text.startsWith("/")) sendSlashCommand(text);
  else send(text);
});

inputEl.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + "px";
  updateSlashMenu();
});

inputEl.addEventListener("keydown", (e) => {
  if (slashMenu && !slashMenu.hidden) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = slashMatches.length;
      slashIdx =
        e.key === "ArrowDown" ? (slashIdx + 1) % n : (slashIdx - 1 + n) % n;
      renderSlashMenu();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      hideSlashMenu();
      return;
    }
    if (
      (e.key === "Enter" && !e.shiftKey) ||
      (e.key === "Tab" && slashMatches.length)
    ) {
      e.preventDefault();
      const cmd = slashMatches[slashIdx] || slashMatches[0];
      if (cmd) completeSlashCommand(cmd.name);
      return;
    }
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    formEl.requestSubmit();
  }
});

messagesEl.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  if (chip.dataset?.prompt) {
    send(chip.dataset.prompt);
    return;
  }
  if (chip.dataset?.recipe) {
    const recipe = AGENT_RECIPES.find((r) => r.id === chip.dataset.recipe);
    if (recipe) {
      if (!agentToggle.checked) {
        agentToggle.checked = true;
        chrome.storage.local.set({ agentMode: true });
      }
      send(recipe.prompt);
    }
  }
});

settingsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());

async function persistSession() {
  if (!history.length) return;
  if (!sessionCreatedAt) sessionCreatedAt = Date.now();
  const record = await saveSession({
    id: currentSessionId,
    provider: providerSelect.value,
    model: modelSelect.value,
    mode: agentToggle.checked ? "agent" : "ask",
    messages: history.slice(),
    createdAt: sessionCreatedAt,
  });
  currentSessionId = record.id;
}

function formatWhen(ts) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString();
}

async function renderHistory() {
  const list = await searchSessions(historySearch.value);
  historyList.innerHTML = "";
  if (!list.length) {
    const li = document.createElement("li");
    li.className = "history-empty";
    li.textContent = historySearch.value.trim()
      ? "No matching chats."
      : "No saved chats yet. Conversations appear here after you send a message.";
    historyList.appendChild(li);
    return;
  }
  for (const s of list) {
    const li = document.createElement("li");
    li.className = "history-item";
    li.dataset.id = s.id;

    const main = document.createElement("button");
    main.className = "history-open";
    main.dataset.id = s.id;
    main.type = "button";
    const title = document.createElement("span");
    title.className = "history-title";
    title.textContent = s.title;
    const meta = document.createElement("span");
    meta.className = "history-meta";
    const count = (s.messages || []).length;
    meta.textContent = `${formatWhen(s.updatedAt)} · ${count} msg${count === 1 ? "" : "s"}`;
    main.appendChild(title);
    main.appendChild(meta);

    const exp = document.createElement("button");
    exp.className = "history-export";
    exp.type = "button";
    exp.title = "Export";
    exp.dataset.export = s.id;
    exp.textContent = "⤓";

    const del = document.createElement("button");
    del.className = "history-del";
    del.type = "button";
    del.title = "Delete";
    del.dataset.del = s.id;
    del.textContent = "🗑";

    li.appendChild(main);
    li.appendChild(exp);
    li.appendChild(del);
    historyList.appendChild(li);
  }
}

function openHistory() {
  setOverlayVisible(historyPanel, true);
  setOverlayVisible(historyBackdrop, true);
  historySearch.value = "";
  renderHistory();
}

function closeHistory() {
  setOverlayVisible(historyPanel, false);
  setOverlayVisible(historyBackdrop, false);
}

async function loadSession(id) {
  const s = await getSession(id);
  if (!s) return;
  history.length = 0;
  resetUsageMeter();
  messagesEl.innerHTML = "";
  currentSessionId = s.id;
  sessionCreatedAt = s.createdAt;
  let lastAssistantEl = null;
  for (const m of s.messages) {
    history.push({ role: m.role, content: m.content, raw: m.raw });
    const el = addMessage(m.role, m.content);
    if (m.role === "assistant" && m.raw) {
      el.appendChild(renderRawBlock(m.raw, "assistant-raw"));
    }
    if (m.role === "assistant") lastAssistantEl = el;
  }
  if (lastAssistantEl) attachRegenerate(lastAssistantEl);
  closeHistory();
}

/// In-conversation find (#42): filters currently loaded `.msg` nodes only.
let findHits = [];
let findIdx = -1;

function findableMessages() {
  return Array.from(
    messagesEl.querySelectorAll(
      ".msg.user, .msg.assistant, .msg.step, .msg.error",
    ),
  );
}

function clearFindHighlights() {
  messagesEl.querySelectorAll(".msg.find-hit, .msg.find-miss, .msg.find-current")
    .forEach((el) => {
      el.classList.remove("find-hit", "find-miss", "find-current");
    });
  findHits = [];
  findIdx = -1;
  if (findCount) findCount.textContent = "0 / 0";
}

function applyFindQuery(raw) {
  const q = String(raw || "").trim().toLowerCase();
  clearFindHighlights();
  const msgs = findableMessages();
  if (!q) {
    if (findCount) findCount.textContent = "0 / 0";
    return;
  }
  for (const el of msgs) {
    const text = (el.textContent || "").toLowerCase();
    if (text.includes(q)) {
      el.classList.add("find-hit");
      findHits.push(el);
    } else {
      el.classList.add("find-miss");
    }
  }
  if (findHits.length) {
    findIdx = 0;
    focusFindHit(0);
  }
  updateFindCount();
}

function updateFindCount() {
  if (!findCount) return;
  if (!findHits.length) {
    findCount.textContent = "0 / 0";
    return;
  }
  findCount.textContent = `${findIdx + 1} / ${findHits.length}`;
}

function focusFindHit(i) {
  if (!findHits.length) return;
  findIdx = ((i % findHits.length) + findHits.length) % findHits.length;
  messagesEl
    .querySelectorAll(".msg.find-current")
    .forEach((el) => el.classList.remove("find-current"));
  const el = findHits[findIdx];
  el.classList.add("find-current");
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  updateFindCount();
}

function openFindBar() {
  if (!findBar || !findInput) return;
  findBar.hidden = false;
  findInput.focus();
  findInput.select();
  applyFindQuery(findInput.value);
}

function closeFindBar() {
  if (!findBar) return;
  findBar.hidden = true;
  clearFindHighlights();
  // Return focus to composer without opening on every keystroke.
  if (inputEl) inputEl.focus();
}

if (findInput) {
  findInput.addEventListener("input", () => applyFindQuery(findInput.value));
  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeFindBar();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!findHits.length) return;
      if (e.shiftKey) focusFindHit(findIdx - 1);
      else focusFindHit(findIdx + 1);
    }
  });
}
if (findPrev) {
  findPrev.addEventListener("click", () => focusFindHit(findIdx - 1));
}
if (findNext) {
  findNext.addEventListener("click", () => focusFindHit(findIdx + 1));
}
if (findClose) {
  findClose.addEventListener("click", () => closeFindBar());
}

document.addEventListener("keydown", (e) => {
  const isFind = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f";
  if (!isFind) return;
  // History overlay owns its own search; do not steal Ctrl+F there.
  if (historyPanel && !historyPanel.hidden) return;
  e.preventDefault();
  if (findBar && !findBar.hidden && document.activeElement === findInput) {
    findInput.select();
    return;
  }
  openFindBar();
});

historyBtn.addEventListener("click", (e) => {
  e.preventDefault();
  e.stopPropagation();
  openHistory();
});
historyClose.addEventListener("click", (e) => {
  e.preventDefault();
  e.stopPropagation();
  closeHistory();
});
historyBackdrop.addEventListener("click", (e) => {
  e.preventDefault();
  closeHistory();
});
historySearch.addEventListener("input", renderHistory);
historyClear.addEventListener("click", async (e) => {
  e.preventDefault();
  await clearSessions();
  renderHistory();
});
historyList.addEventListener("click", async (e) => {
  const del = e.target.closest("[data-del]");
  if (del) {
    e.preventDefault();
    await deleteSession(del.dataset.del);
    renderHistory();
    return;
  }
  const exp = e.target.closest("[data-export]");
  if (exp) {
    e.preventDefault();
    const s = await getSession(exp.dataset.export);
    if (s) await exportSession(s);
    return;
  }
  const open = e.target.closest(".history-open");
  if (open) {
    e.preventDefault();
    loadSession(open.dataset.id);
  }
});

function buildMarkdown(messages, meta = {}) {
  const now = new Date();
  const lines = [
    `# Involvex AI — session`,
    "",
    `- Date: ${meta.date || now.toLocaleString()}`,
    `- Provider/model: ${meta.providerLine || providerLine.textContent} · ${meta.model || modelSelect.value}`,
    `- Mode: ${meta.mode || (agentToggle.checked ? "Agent" : "Ask")}`,
    "",
    "---",
    "",
  ];
  for (const m of messages) {
    const who = m.role === "user" ? "You" : "Assistant";
    const content =
      typeof m.content === "string" ? m.content : String(m.content || "");
    lines.push(`## ${who}`, "", content, "");
  }
  return lines.join("\n");
}

function downloadMarkdown(markdown, filename) {
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function exportSession(sessionOrNull) {
  const msgs = sessionOrNull?.messages || history;
  if (!msgs || !msgs.length) {
    showToast("Nothing to export yet — start a chat first.");
    return;
  }
  const now = new Date();
  const filename = `involvex-ai-${now.toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md`;
  const markdown = buildMarkdown(msgs, {
    date: sessionOrNull?.updatedAt
      ? new Date(sessionOrNull.updatedAt).toLocaleString()
      : now.toLocaleString(),
    providerLine: sessionOrNull
      ? `${sessionOrNull.provider || "session"} · ${sessionOrNull.model || ""}`
      : providerLine.textContent,
    model: sessionOrNull?.model || modelSelect.value,
    mode: sessionOrNull?.mode || (agentToggle.checked ? "Agent" : "Ask"),
  });

  const file = new File([markdown], filename, { type: "text/markdown" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: "Involvex AI chat",
        text: sessionOrNull?.title || "Exported chat",
      });
      showToast("Shared.");
      return;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return;
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(markdown);
      showToast("Copied — paste into Notes / Drive.");
      return;
    }
  } catch (_) {
    // fall through
  }

  downloadMarkdown(markdown, filename);
  showToast("Download started (desktop).");
}

async function exportMarkdown() {
  await exportSession(null);
}

async function loadPrompts() {
  const { settings } = await chrome.storage.local.get("settings");
  const custom = settings?.prompts;
  return Array.isArray(custom) && custom.length ? custom : DEFAULT_PROMPTS;
}

async function renderQuickChips(container) {
  container.querySelector(".quick")?.remove();
  const prompts = await loadPrompts();
  const quick = document.createElement("div");
  quick.className = "quick";
  for (const p of prompts) {
    if (!p || !p.prompt) continue;
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.type = "button";
    btn.dataset.prompt = p.prompt;
    btn.textContent = p.label || p.prompt;
    quick.appendChild(btn);
  }
  // #51: starter agent recipes, shown only when Agent mode is on.
  if (agentToggle.checked) {
    for (const r of AGENT_RECIPES) {
      const btn = document.createElement("button");
      btn.className = "chip recipe";
      btn.type = "button";
      btn.dataset.recipe = r.id;
      btn.title = r.hint || r.label;
      btn.textContent = `🤖 ${r.label}`;
      quick.appendChild(btn);
    }
  }
  container.appendChild(quick);
}

/// Re-renders empty-state chips (e.g. after the Agent toggle flips).
async function refreshEmptyChips() {
  if (history.length) return;
  const empty = messagesEl.querySelector(".empty");
  if (empty) await renderQuickChips(empty);
}

async function newChat() {
  history.length = 0;
  currentSessionId = null;
  sessionCreatedAt = null;
  agentCanContinue = false;
  agentContinueStateKey = null;
  resetUsageMeter();
  messagesEl.innerHTML = "";
  const div = document.createElement("div");
  div.className = "empty";
  const title = document.createElement("p");
  title.className = "empty-title";
  title.textContent = "New chat";
  const sub = document.createElement("p");
  sub.className = "empty-sub";
  sub.textContent =
    "Ask about this page, or turn on Agent mode to let me act on it.";
  div.appendChild(title);
  div.appendChild(sub);
  messagesEl.appendChild(div);
  await renderQuickChips(div);
}

exportBtn.addEventListener("click", (e) => {
  e.preventDefault();
  exportMarkdown();
});
newBtn.addEventListener("click", (e) => {
  e.preventDefault();
  clearAttachment();
  newChat();
});

attachBtn?.addEventListener("click", () => attachInput?.click());
attachRemove?.addEventListener("click", () => clearAttachment());
attachInput?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const isPdf =
    file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  if (isPdf) {
    if (file.size > ATTACH_MAX_PDF_BYTES) {
      showToast("PDF too large (max 10MB).");
      clearAttachment();
      return;
    }
    try {
      showToast("Extracting PDF text…");
      const buf = await file.arrayBuffer();
      const { text, pages, truncated, encrypted } = await extractPdfText(buf);
      if (encrypted) {
        showToast("Encrypted PDF — cannot extract text.");
        logError("pdf/encrypted", file.name || "pdf");
        clearAttachment();
        return;
      }
      if (!text) {
        showToast("No readable text — scanned PDF needs OCR (not supported).");
        logError("pdf/scanned", file.name || "pdf");
        clearAttachment();
        return;
      }
      pendingAttachment = { kind: "pdf", text, name: file.name || "doc.pdf" };
      if (attachThumb) attachThumb.hidden = true;
      if (attachName) {
        attachName.textContent = `📄 ${pendingAttachment.name}${pages ? ` (${pages}p)` : ""}${truncated ? " — truncated" : ""}`;
      }
      if (attachPreview) attachPreview.hidden = false;
      showToast("PDF attached — ask to summarize it.");
    } catch (err) {
      showToast(`Could not read PDF: ${err.message || err}`);
      logError("pdf/extract", String((err && err.message) || err));
      clearAttachment();
    }
    return;
  }
  if (!file.type.startsWith("image/")) {
    showToast("Only images and PDFs can be attached.");
    clearAttachment();
    return;
  }
  if (file.size > ATTACH_MAX_IMAGE_BYTES) {
    showToast("Image too large (max 5MB).");
    clearAttachment();
    return;
  }
  if (!providerSupportsVision(providerSelect.value)) {
    showToast(
      "Current provider has no vision support — attach anyway or switch provider.",
    );
  }
  try {
    const dataUrl = await processAttachedImage(file);
    pendingAttachment = { kind: "image", dataUrl, name: file.name || "image" };
    if (attachThumb) {
      attachThumb.hidden = false;
      attachThumb.src = dataUrl;
      attachThumb.alt = "";
    }
    if (attachName) attachName.textContent = pendingAttachment.name;
    if (attachPreview) attachPreview.hidden = false;
  } catch (err) {
    showToast(`Could not attach image: ${err.message || err}`);
    clearAttachment();
  }
});

agentToggle.addEventListener("change", () => {
  chrome.storage.local.set({ agentMode: agentToggle.checked });
  agentCanContinue = false;
  agentContinueStateKey = null;
  refreshEmptyChips();
});

ragToggle.addEventListener("change", () => {
  chrome.storage.local.set({ ragMode: ragToggle.checked });
});

contextSelect?.addEventListener("change", () => {
  const section = contextSelect.value;
  chrome.storage.local.set({ contextSection: section });
  try {
    localStorage.setItem("involvex-context-section", section);
  } catch (_) {
    // storage blocked — chrome.storage is the source of truth anyway
  }
  // Update char count display
  updateContextCharCount(section);
});

visionToggle.addEventListener("change", () => {
  chrome.storage.local.set({ visionMode: visionToggle.checked });
});

agentPauseBtn?.addEventListener("click", () => {
  if (!activeAgentPort) return;
  if (agentPaused) {
    activeAgentPort.postMessage({ type: "resume" });
    agentPaused = false;
    agentPauseBtn.textContent = "Pause";
    showAgentBar("Resuming…");
  } else {
    activeAgentPort.postMessage({ type: "pause" });
    agentPaused = true;
    agentPauseBtn.textContent = "Resume";
    showAgentBar("Paused");
  }
});

agentCancelBtn?.addEventListener("click", () => {
  if (!activeAgentPort) return;
  activeAgentPort.postMessage({ type: "cancel" });
  showAgentBar("Cancelling…");
  agentCanContinue = false;
  agentContinueStateKey = null;
});

stopBtn?.addEventListener("click", (e) => {
  e.preventDefault();
  if (!askAbortController || askAbortController.signal.aborted) return;
  askAbortController.abort();
  setStatus("Stopped");
});

confirmOk?.addEventListener("click", () => replyConfirm(true));
confirmDeny?.addEventListener("click", () => replyConfirm(false));

function hostMatches(list, host) {
  return (list || []).some((d) => host === d || host.endsWith(`.${d}`));
}

async function applyAgentSitePolicy() {
  agentPolicyNote = "";
  agentToggle.disabled = false;
  const { settings } = await chrome.storage.local.get("settings");
  const allow = settings?.agentSites?.allow || [];
  const deny = settings?.agentSites?.deny || [];
  if (!allow.length && !deny.length) return;

  let host = "";
  try {
    const tab = targetTabId
      ? await chrome.tabs.get(targetTabId)
      : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (tab?.url)
      host = new URL(tab.url).hostname.replace(/^www\./, "").toLowerCase();
  } catch (_) {
    return;
  }
  if (!host) return;

  if (hostMatches(deny, host)) {
    agentToggle.checked = false;
    agentToggle.disabled = true;
    agentPolicyNote = `Agent blocked on ${host}`;
    await chrome.storage.local.set({ agentMode: false });
    return;
  }
  if (hostMatches(allow, host)) {
    agentToggle.checked = true;
    agentToggle.disabled = false;
    agentPolicyNote = `Agent auto-enabled on ${host}`;
    await chrome.storage.local.set({ agentMode: true });
  }
}
modelSelect.addEventListener("change", async () => {
  const { settings } = await chrome.storage.local.get("settings");
  const s = settings || { provider: "gemini" };
  const p = s.provider;
  s[p] = { ...(s[p] || {}), model: modelSelect.value };
  await chrome.storage.local.set({ settings: s });
});

providerSelect.addEventListener("change", async () => {
  const { settings } = await chrome.storage.local.get("settings");
  const s = settings || { provider: "gemini" };
  s.provider = providerSelect.value;
  await chrome.storage.local.set({ settings: s });
  await refreshHeader();
});

const PANEL_PROVIDER_LABELS = {
  gemini: "Gemini",
  openai: "OpenAI",
  anthropic: "Claude",
  openrouter: "OpenRouter",
  opencode: "OpenCode",
  custom: "Custom",
  ollama: "Ollama",
  fastvlm: "FastVLM",
};

async function refreshHeader() {
  const { settings } = await chrome.storage.local.get("settings");
  const s = settings || { provider: "gemini" };
  const info = PROVIDERS[s.provider];
  const cfg = s[s.provider] || {};
  const currentModel = cfg.model || info?.defaultModel || "";

  providerSelect.innerHTML = "";
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent =
      PANEL_PROVIDER_LABELS[id] || p.label.replace(/ \(.*\)$/, "");
    if (id === s.provider) opt.selected = true;
    providerSelect.appendChild(opt);
  }

  const models = (
    cfg.models && cfg.models.length ? cfg.models : info?.knownModels || []
  ).slice();
  if (currentModel && !models.includes(currentModel))
    models.unshift(currentModel);
  modelSelect.innerHTML = "";
  if (models.length === 0) {
    const opt = document.createElement("option");
    opt.textContent = currentModel || "(set model in Settings)";
    opt.value = currentModel;
    modelSelect.appendChild(opt);
  } else {
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      if (m === currentModel) opt.selected = true;
      modelSelect.appendChild(opt);
    }
  }

  const missingKey = info?.needsKey && !cfg.apiKey;
  const backup = s.backup || {};
  let line = info?.label || s.provider;
  if (backup.lastBackup) {
    line += ` · backed up ${new Date(backup.lastBackup).toLocaleDateString()}`;
  }
  if (missingKey) {
    providerLine.textContent = `⚠ ${info.label}: no API key set — tap to open Settings`;
    providerLine.classList.add("warn");
    providerLine.onclick = () => chrome.runtime.openOptionsPage();
  } else {
    providerLine.textContent = agentPolicyNote
      ? `${line} · ${agentPolicyNote}`
      : line;
    providerLine.classList.remove("warn");
    providerLine.onclick = null;
  }

  const canVision = providerSupportsVision(s.provider);
  visionWrap.classList.toggle("disabled", !canVision);
  if (!canVision) visionToggle.checked = false;
}

async function applyTheme(themePref) {
  const pref = themePref || "system";
  let resolved = pref;
  if (pref === "system") {
    resolved = window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  document.documentElement.dataset.theme = resolved;
}

async function loadAndApplyTheme() {
  const { settings } = await chrome.storage.local.get("settings");
  await applyTheme(settings?.theme || "system");
}

async function init() {
  await loadAndApplyTheme();
  const {
    agentMode,
    pendingPrompt,
    targetTabId: tid,
    ragMode,
    visionMode,
  } = await chrome.storage.local.get([
    "agentMode",
    "pendingPrompt",
    "targetTabId",
    "ragMode",
    "visionMode",
  ]);
  targetTabId = tid ?? null;
  const validId = await validateTargetTab(targetTabId);
  if (validId == null && targetTabId != null) {
    targetTabId = null;
    await chrome.storage.local.set({ targetTabId: null });
  } else {
    targetTabId = validId != null ? validId : targetTabId;
  }
  agentToggle.checked = !!agentMode;
  ragToggle.checked = ragMode !== false;
  visionToggle.checked = !!visionMode;
  await loadContextSection();
  await applyAgentSitePolicy();
  await refreshHeader();
  loadPinnedIds();
  const staticQuick = emptyEl?.querySelector(".quick");
  if (staticQuick) {
    staticQuick.remove();
    await renderQuickChips(emptyEl);
  }
  if (pendingPrompt) {
    await chrome.storage.local.remove("pendingPrompt");
    send(pendingPrompt);
  }
  inputEl.focus();

  // Add scroll event listener for message virtualization
  messagesEl.addEventListener("scroll", renderVisibleMessages);
}

chrome.runtime.onMessage.addListener(async (msg) => {
  if (msg && msg.event === "panel-refocus") {
    const { pendingPrompt, targetTabId: tid } = await chrome.storage.local.get([
      "pendingPrompt",
      "targetTabId",
    ]);
    if (tid != null) targetTabId = tid;
    const validId = await validateTargetTab(targetTabId);
    if (validId == null && targetTabId != null) {
      targetTabId = null;
      await chrome.storage.local.set({ targetTabId: null });
      showToast("Previous tab unavailable — using the active tab.");
    } else if (validId != null) {
      targetTabId = validId;
    }
    await applyAgentSitePolicy();
    await refreshHeader();
    if (pendingPrompt) {
      await chrome.storage.local.remove("pendingPrompt");
      send(pendingPrompt);
    }
  }
  if (msg && msg.event === "command") {
    if (msg.command === "new_chat") {
      await newChat();
      return;
    }
    if (msg.command === "toggle_agent") {
      const { agentMode } = await chrome.storage.local.get("agentMode");
      agentToggle.checked = !!agentMode;
      return;
    }
    if (msg.command === "toggle_rag") {
      const { ragMode } = await chrome.storage.local.get("ragMode");
      ragToggle.checked = ragMode !== false;
    }
  }
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.settings) {
    applyAgentSitePolicy().then(() => refreshHeader());
    const theme = changes.settings.newValue?.theme;
    if (theme != null || changes.settings.oldValue?.theme != null) {
      applyTheme(changes.settings.newValue?.theme || "system");
    }
  }
  if (changes.agentMode && !agentToggle.disabled) {
    agentToggle.checked = !!changes.agentMode.newValue;
  }
  if (changes.ragMode) {
    ragToggle.checked = changes.ragMode.newValue !== false;
  }
  if (changes.contextSection && contextSelect) {
    const v = changes.contextSection.newValue;
    if (v && VALID_CONTEXT_SECTIONS.includes(v)) {
      contextSelect.value = v;
      updateContextCharCount(v);
    }
  }
});

window
  .matchMedia("(prefers-color-scheme: light)")
  .addEventListener("change", async () => {
    const { settings } = await chrome.storage.local.get("settings");
    if ((settings?.theme || "system") === "system") applyTheme("system");
  });

function updateContextCharCount(section) {
  const charCountEl = document.getElementById("contextCharCount");
  if (!charCountEl) return;
  let estimatedChars = 0;
  if (section === "full") {
    estimatedChars = 12000;
  } else if (section === "summary") {
    estimatedChars = 3000;
  } else if (section === "selection") {
    estimatedChars = 500;
  } else if (section === "header") {
    estimatedChars = 2000;
  } else if (section === "rag") {
    // RAG uses excerpts, estimate around 40% of full page
    estimatedChars = 4800;
  }
  const maxChars = 12000;
  charCountEl.textContent = `${estimatedChars} / ${maxChars} chars`;
}

const VALID_CONTEXT_SECTIONS = [
  "full",
  "rag",
  "selection",
  "header",
  "summary",
];

async function loadContextSection() {
  if (!contextSelect) return "full";
  let saved = null;
  try {
    saved = localStorage.getItem("involvex-context-section");
  } catch (_) {
    // ignore — fall through to chrome.storage
  }
  if (!saved || !VALID_CONTEXT_SECTIONS.includes(saved)) {
    try {
      const stored = await chrome.storage.local.get("contextSection");
      saved = stored.contextSection;
    } catch (_) {
      saved = null;
    }
  }
  const section =
    saved && VALID_CONTEXT_SECTIONS.includes(saved) ? saved : "full";
  contextSelect.value = section;
  updateContextCharCount(section);
  return section;
}

async function validateTargetTab(tabId) {
  if (tabId == null) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.id) return null;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {},
      });
    } catch (_) {
      return null;
    }
    return tab.id;
  } catch (_) {
    return null;
  }
}

init();

function getCachedPageText(tabId) {
  try {
    const cached = localStorage.getItem(`involvex-page-cache-${tabId}`);
    if (!cached) return null;
    const { text, timestamp } = JSON.parse(cached);
    const now = Date.now();
    if (now - timestamp > PAGE_CACHE_TTL) {
      localStorage.removeItem(`involvex-page-cache-${tabId}`);
      return null;
    }
    return text;
  } catch (_) {
    return null;
  }
}

function setCachedPageText(tabId, text) {
  try {
    localStorage.setItem(
      `involvex-page-cache-${tabId}`,
      JSON.stringify({ text, timestamp: Date.now() }),
    );
  } catch (_) {
    // localStorage full or blocked — silently persist what we can
  }
}
