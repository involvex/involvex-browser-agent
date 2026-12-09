// Retry / backoff helpers (#44) — static + behavioral.
// Run with: node tests/retry-backoff-test.js
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const providersSrc = readFileSync(join(root, "src", "providers.js"), "utf8");
const optionsSrc = readFileSync(join(root, "src", "options.js"), "utf8");

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) passed++;
  else failed++;
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}`);
}

check(
  "providers: withBackoff exported",
  providersSrc.includes("export async function withBackoff"),
);
check(
  "providers: isRetryableError exported",
  providersSrc.includes("export function isRetryableError"),
);
check(
  "providers: chat wraps withBackoff",
  providersSrc.includes("label: `chat/${provider}`"),
);
check(
  "providers: chatStream falls back on retryable transport",
  providersSrc.includes("falling back to chat() with backoff"),
);
check(
  "options: modelListHint Ollama CORS copy",
  optionsSrc.includes("OLLAMA_ORIGINS=* ollama serve"),
);
check(
  "options: empty model list hint",
  optionsSrc.includes("No models found"),
);

const { isRetryableError, isAbortError, withBackoff } = await import(
  pathToFileURL(join(root, "src", "providers.js")).href
);

check("isRetryableError: 429", isRetryableError(new Error("429 Too Many Requests")));
check("isRetryableError: 503", isRetryableError(new Error("503 Service Unavailable")));
check("isRetryableError: failed to fetch", isRetryableError(new Error("Failed to fetch")));
check("isRetryableError: not 401", !isRetryableError(new Error("401 Unauthorized")));
check("isRetryableError: not 400", !isRetryableError(new Error("400 Bad Request")));
check(
  "isRetryableError: not abort",
  !isRetryableError(Object.assign(new Error("Aborted"), { name: "AbortError" })),
);
check("isAbortError: AbortError name", isAbortError({ name: "AbortError", message: "x" }));

let calls = 0;
const ok = await withBackoff(async () => {
  calls++;
  if (calls < 2) throw new Error("503 flaky");
  return "ok";
});
check("withBackoff: retries then succeeds", ok === "ok" && calls === 2);

let hardCalls = 0;
let hardErr = null;
try {
  await withBackoff(async () => {
    hardCalls++;
    throw new Error("401 Unauthorized");
  });
} catch (e) {
  hardErr = e;
}
check(
  "withBackoff: does not retry auth errors",
  hardCalls === 1 && /401/.test(String(hardErr && hardErr.message)),
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
