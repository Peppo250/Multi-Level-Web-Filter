// Launches Playwright Chromium, optionally with the extension loaded.
import { chromium } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const EXT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "extension");

export async function launch({ withExtension = true, mapAllTo = null, headless = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mlwf-profile-"));
  const args = ["--disable-gpu"];
  if (withExtension) args.push(`--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`);
  if (mapAllTo) args.push(`--host-resolver-rules=MAP * 127.0.0.1:${mapAllTo}`, "--ignore-certificate-errors");
  const context = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    headless,
    args,
    ignoreHTTPSErrors: !!mapAllTo,
    viewport: { width: 1280, height: 900 },
  });
  let extensionId = null;
  if (withExtension) {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 30000 });
    extensionId = new URL(sw.url()).host;
    // Let the worker load its data and the static rulesets settle.
    await sw.evaluate(async () => { await chrome.storage.local.get(null); return true; });
    await new Promise((r) => setTimeout(r, 1500));
  }
  return {
    context,
    extensionId,
    worker: () => context.serviceWorkers()[0],
    close: async () => { await context.close(); try { rmSync(dir, { recursive: true, force: true }); } catch {} },
  };
}

// Waits until the page is quiet so the async element/page filters have finished.
export async function settle(page, ms = 1200) {
  try { await page.waitForLoadState("networkidle", { timeout: 15000 }); } catch {}
  await page.waitForTimeout(ms);
}

export function prf(pairs) { // pairs: [{truth: bool(bad), pred: bool(blocked)}]
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const { truth, pred } of pairs) {
    if (truth && pred) tp++; else if (!truth && pred) fp++; else if (truth && !pred) fn++; else tn++;
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision: +precision.toFixed(4), recall: +recall.toFixed(4), f1: +f1.toFixed(4), tp, fp, fn, tn, n: pairs.length };
}
