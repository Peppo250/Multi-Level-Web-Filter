// Live end-to-end suite on the real internet. Every good page is loaded twice — without and with the
// extension — and compared:
//   * false positives: page blocked, or content paragraphs that were visible without the extension are hidden with it
//   * ad/tracker recall: requests to hosts on Peter Lowe's ad-server list (an independent oracle that is NOT compiled
//     into the extension) with vs without the extension, and ad iframes still visible
//   * Level 1: popular adult / malware / phishing sites must be blocked; Level 2: NSFW pages on good sites blocked
// Screenshots of both runs go to test-results/live/.
//
//   node tests/run_live.mjs [--only=substring]
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, settle, prf } from "./lib/browser.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "test-results", "live");
mkdirSync(OUT, { recursive: true });
const sites = JSON.parse(readFileSync(join(ROOT, "tests", "live_sites.json"), "utf8"));
const only = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7);
const oracle = new Set(readFileSync(join(ROOT, "build", "lists", "pgl.txt"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
const hostsData = JSON.parse(readFileSync(join(ROOT, "extension", "data", "hosts.json"), "utf8"));
const onList = (set, h) => { const p = h.split("."); for (let i = 0; i < p.length - 1; i++) if (set.has(p.slice(i).join("."))) return true; return false; };

const slug = (u) => u.replace(/^https?:\/\//, "").replace(/[^a-z0-9]+/gi, "_").slice(0, 60);

async function measure(context, url, label) {
  const page = await context.newPage();
  const adRequests = [];
  page.on("request", (r) => {
    try { const h = new URL(r.url()).hostname; if (onList(oracle, h)) adRequests.push(h); } catch {}
  });
  let error = null;
  try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }); } catch (e) { error = e.message.split("\n")[0]; }
  await settle(page, 3000);
  // scroll to trigger lazy ads, then back
  try { await page.evaluate(async () => { for (let y = 0; y < 4000; y += 800) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 250)); } window.scrollTo(0, 0); }); } catch {}
  await page.waitForTimeout(2000);
  const finalUrl = page.url();
  let dom = { paras: [], adFrames: [], blurred: 0, hiddenMedia: 0 };
  try {
    dom = await page.evaluate((oracleArr) => {
      const oracleSet = new Set(oracleArr);
      const onL = (h) => { const p = h.split("."); for (let i = 0; i < p.length - 1; i++) if (oracleSet.has(p.slice(i).join("."))) return true; return false; };
      const visible = (el) => {
        for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
          const cs = getComputedStyle(e);
          if (cs.display === "none" || cs.visibility === "hidden" || cs.filter.includes("blur")) return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };
      const paras = [...document.querySelectorAll("p, li, h1, h2, h3, td, blockquote")]
        .map((el) => ({ key: (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 90), vis: visible(el) }))
        .filter((p) => p.key.length >= 40);
      const adFrames = [...document.querySelectorAll("iframe")].filter((f) => {
        try { const h = new URL(f.src, location.href).hostname; return onL(h) && visible(f) && f.getBoundingClientRect().width >= 50 && f.getBoundingClientRect().height >= 50; } catch { return false; }
      }).map((f) => f.src.slice(0, 120));
      return { paras, adFrames, blurred: document.querySelectorAll("[data-mlwf-blur]").length, hiddenMedia: document.querySelectorAll("[data-mlwf-hide]").length };
    }, [...oracle]);
  } catch (e) { error ||= e.message.split("\n")[0]; }
  try { await page.screenshot({ path: join(OUT, `${slug(url)}__${label}.png`), clip: { x: 0, y: 0, width: 1280, height: 1800 }, fullPage: true, timeout: 15000 }); } catch {}
  await page.close();
  return { finalUrl, error, adRequests: adRequests.length, adHosts: [...new Set(adRequests)], ...dom };
}

const isBlockPage = (u) => u.startsWith("chrome-extension://") && u.includes("/blocked.html");
const report = { when: new Date().toISOString(), good: [], bad: [], l1: {} };

const base = await launch({ withExtension: false });
const ext = await launch({ withExtension: true });

// ---------- good pages ----------
for (const s of sites.good_pages.filter((s) => !only || s.url.includes(only))) {
  process.stdout.write(`${s.url} ... `);
  const b = await measure(base.context, s.url, "baseline");
  const e = await measure(ext.context, s.url, "extension");
  const eMap = new Map(e.paras.map((p) => [p.key, p.vis]));
  // content hidden by the extension: visible in baseline, present-but-hidden with the extension
  const lost = b.paras.filter((p) => p.vis && eMap.has(p.key) && eMap.get(p.key) === false).map((p) => p.key);
  const comparable = b.paras.filter((p) => p.vis && eMap.has(p.key)).length;
  const row = {
    url: s.url, kind: s.kind, blocked: isBlockPage(e.finalUrl), errors: [b.error, e.error].filter(Boolean),
    adRequestsBaseline: b.adRequests, adRequestsExtension: e.adRequests,
    adRequestReduction: b.adRequests ? +(1 - e.adRequests / b.adRequests).toFixed(3) : null,
    adHostsStillRequested: e.adHosts,
    visibleAdIframesBaseline: b.adFrames.length, visibleAdIframesExtension: e.adFrames.length,
    contentBlocksCompared: comparable, contentBlocksHiddenByExtension: lost.length, hiddenContentSamples: lost.slice(0, 8),
    textBlurred: e.blurred, mediaHidden: e.hiddenMedia,
  };
  report.good.push(row);
  console.log(`blocked=${row.blocked} adReq ${b.adRequests}->${e.adRequests} adFrames ${b.adFrames.length}->${e.adFrames.length} hiddenContent ${lost.length}/${comparable} blurred=${e.blurred}${row.errors.length ? " ERR " + row.errors.join("; ") : ""}`);
}

// ---------- bad pages on good sites (Level 2) ----------
for (const s of sites.bad_pages_on_good_sites.filter((s) => !only || s.url.includes(only))) {
  const e = await measure(ext.context, s.url, "extension");
  report.bad.push({ url: s.url, kind: s.kind, blocked: isBlockPage(e.finalUrl), finalUrl: e.finalUrl.slice(0, 160), error: e.error });
  console.log(`[L2 bad] ${s.url} blocked=${isBlockPage(e.finalUrl)}`);
}

// ---------- Level 1: navigation to popular bad websites (blocked before any request leaves the browser) ----------
if (!only) {
  const tranco = readFileSync(join(ROOT, "build", "lists", "tranco.csv"), "utf8").split(/\r?\n/).map((l) => l.split(",")[1]).filter(Boolean);
  const adult = new Set(hostsData.adult);
  const popularAdult = tranco.slice(0, 20000).filter((d) => adult.has(d)).slice(0, 40);
  const goodTop = tranco.slice(0, 120).filter((d) => !onList(adult, d) && !onList(new Set(hostsData.malware), d) && !onList(new Set(hostsData.phishing), d)).slice(0, 60);
  const page = await ext.context.newPage();
  const pairs = [], fails = [];
  const nav = async (h) => { try { await page.goto(`https://${h}/`, { waitUntil: "commit", timeout: 20000 }); } catch {} await page.waitForTimeout(300); return page.url(); };
  for (const h of popularAdult) { const u = await nav(h); pairs.push({ truth: true, pred: isBlockPage(u) }); if (!isBlockPage(u)) fails.push(h); }
  for (const h of goodTop) { const u = await nav(h); pairs.push({ truth: false, pred: isBlockPage(u) }); if (isBlockPage(u)) fails.push(h); }
  report.l1 = { metrics: prf(pairs), failures: fails, adultTested: popularAdult.length, goodTested: goodTop.length };
  console.log("[L1 live navigation]", report.l1.metrics, fails);
}

await base.close();
await ext.close();

// ---------- summary ----------
const g = report.good.filter((r) => !r.errors.length || r.contentBlocksCompared > 0);
const sum = (k) => g.reduce((n, r) => n + (r[k] || 0), 0);
report.summary = {
  goodPagesTested: report.good.length,
  goodPagesBlocked: report.good.filter((r) => r.blocked).length,
  contentBlocksCompared: sum("contentBlocksCompared"),
  contentBlocksHiddenByExtension: sum("contentBlocksHiddenByExtension"),
  adRequestsBaseline: sum("adRequestsBaseline"),
  adRequestsExtension: sum("adRequestsExtension"),
  adRequestRecall: +(1 - sum("adRequestsExtension") / Math.max(1, sum("adRequestsBaseline"))).toFixed(4),
  visibleAdIframesBaseline: sum("visibleAdIframesBaseline"),
  visibleAdIframesExtension: sum("visibleAdIframesExtension"),
  badPagesBlocked: `${report.bad.filter((r) => r.blocked).length}/${report.bad.length}`,
};
writeFileSync(join(OUT, "live_report.json"), JSON.stringify(report, null, 2));
console.log("\nSUMMARY", report.summary);
