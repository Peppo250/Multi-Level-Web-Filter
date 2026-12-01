// Evaluation on public websites built specifically for testing ad blockers / content filters.
//
//   node tests/run_testsites.mjs [--only=name]
//
// Every page is loaded twice: without the extension (baseline) and with it. Scoring rules:
//   * positives = what the test site itself labels as an ad / tracker / bad item
//   * negatives = what the site needs to work: its own documents, scripts, styles, fonts, content images, and
//                 explicit "should not be affected" items
//   * TP = positive blocked · FN = positive not blocked · FP = negative blocked · TN = negative left alone
//   * Items already blocked or unreachable WITHOUT the extension (ISP / DNS filtering on the test machine) are
//     excluded and listed, so only the extension's own effect is scored.
// Results: test-results/testsites/testsites_report.json (+ before/after screenshots).
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, settle } from "./lib/browser.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "test-results", "testsites");
mkdirSync(OUT, { recursive: true });
const ONLY = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7);
const pgl = new Set(readFileSync(join(ROOT, "build", "lists", "pgl.txt"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
const onList = (set, h) => { const p = h.split("."); for (let i = 0; i < p.length - 1; i++) if (set.has(p.slice(i).join("."))) return true; return false; };
const siteOf = (h) => h.split(".").slice(-2).join(".");
const INFRA_CDN = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|ajax\.googleapis\.com|code\.jquery\.com|wp\.com|gravatar\.com|w\.org|s\.w\.org|github\.io|githubusercontent\.com)$/;

export function metrics(tp, fp, fn, tn) {
  const r = (x) => +x.toFixed(4);
  const precision = tp + fp ? tp / (tp + fp) : 1, recall = tp + fn ? tp / (tp + fn) : 1;
  const n = tp + fp + fn + tn;
  return {
    precision: r(precision), recall: r(recall), f1: r(precision + recall ? (2 * precision * recall) / (precision + recall) : 0),
    accuracy: r(n ? (tp + tn) / n : 1), specificity: r(tn + fp ? tn / (tn + fp) : 1),
    falsePositiveRate: r(tn + fp ? fp / (tn + fp) : 0), falseNegativeRate: r(tp + fn ? fn / (tp + fn) : 0),
    tp, fp, fn, tn, n,
  };
}
const addM = (...ms) => metrics(...["tp", "fp", "fn", "tn"].map((k) => ms.reduce((s, m) => s + (m?.[k] || 0), 0)));

// ---------------- page loading with full request accounting ----------------
async function load(context, url, { wait = 8000, scroll = true, before = null } = {}) {
  const page = await context.newPage();
  const reqs = new Map();
  page.on("request", (r) => { try { if (!reqs.has(r.url())) reqs.set(r.url(), { host: new URL(r.url()).hostname, type: r.resourceType(), status: "pending" }); } catch {} });
  page.on("requestfinished", (r) => { const e = reqs.get(r.url()); if (e) e.status = "ok"; });
  page.on("requestfailed", (r) => { const e = reqs.get(r.url()); if (e && e.status !== "ok") e.status = /BLOCKED_BY_CLIENT/.test(r.failure()?.errorText || "") ? "blocked" : "failed"; });
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 }); } catch {}
  try { if (before) await before(page); } catch {}
  try { await settle(page, wait); } catch {}
  if (scroll && !page.isClosed()) {
    try { await page.evaluate(async () => { for (let y = 0; y < 6000; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 250)); } window.scrollTo(0, 0); }); } catch {}
    try { await page.waitForTimeout(2000); } catch {}
  }
  return { page, reqs: [...reqs.entries()].map(([u, v]) => ({ url: u, ...v })) };
}
const shot = async (page, name) => { try { if (!page.isClosed()) await page.screenshot({ path: join(OUT, name), fullPage: true, timeout: 20000 }); } catch {} };
const closeAll = async (...ps) => { for (const p of ps) try { await p.close(); } catch {} };
const safeEval = async (page, fn, arg, fallback) => { try { return page.isClosed() ? fallback : await page.evaluate(fn, arg); } catch { return fallback; } };

function hostStatus(reqs, host) {
  const rs = reqs.filter((r) => r.host === host || r.host.endsWith("." + host));
  if (!rs.length) return "none";
  if (rs.some((r) => r.status === "blocked")) return "blocked";
  if (rs.some((r) => r.status === "ok")) return "ok";
  return "failed";
}

// Requests the site needs (negatives). isPositive marks requests that are test targets (never negatives).
// First-party analytics (Plausible, Matomo, ...) is tracking, not something the page needs: never a negative.
const ANALYTICS = /plausible|matomo|piwik|umami|\/analytics|gtag|google-analytics|googletagmanager|beacon|collect\?/i;
function infraScore(base, ext, isNegative) {
  const e = new Map(ext.map((r) => [r.url, r]));
  let fp = 0, tn = 0; const blocked = [];
  for (const r of base) {
    if (r.status !== "ok" || /^(data|blob|chrome-extension):/.test(r.url) || ANALYTICS.test(r.url) || !isNegative(r)) continue;
    if (e.get(r.url)?.status === "blocked") { fp++; blocked.push(r.url); } else tn++;
  }
  return { fp, tn, blocked };
}

// Element-level: media in the page whose size is a standard IAB ad size = ad (positive); other visible
// images/iframes in the content = content (negative). Matched between runs by src.
const IAB = [[728, 90], [300, 250], [336, 280], [160, 600], [300, 600], [320, 50], [320, 100], [970, 90], [970, 250], [468, 60], [234, 60], [120, 600], [250, 250], [200, 200], [300, 50], [300, 100]];
async function mediaInventory(page) {
  return safeEval(page, ([iab, adHosts]) => {
    const adSet = new Set(adHosts);
    const adHost = (u) => { try { const p = new URL(u, location.href).hostname.split("."); for (let i = 0; i < p.length - 1; i++) if (adSet.has(p.slice(i).join("."))) return true; } catch {} return false; };
    const vis = (el) => {
      for (let x = el; x && x.nodeType === 1; x = x.parentElement) { const cs = getComputedStyle(x); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return false; }
      const r = el.getBoundingClientRect(); return r.width >= 30 && r.height >= 30;
    };
    return [...document.querySelectorAll("img, iframe, video, ins, embed, object")].map((el) => {
      const r = el.getBoundingClientRect();
      const src = el.currentSrc || el.src || el.getAttribute("data-src") || el.id || el.className || "";
      // ad = standard IAB ad size, or served by a known ad server (Peter Lowe's list), or AdSense/GPT markup
      const ad = iab.some(([w, h]) => Math.abs(r.width - w) <= 6 && Math.abs(r.height - h) <= 6)
        || adHost(el.currentSrc || el.src || "") || el.matches("ins.adsbygoogle, [id^='google_ads_iframe'], [id^='aswift_']");
      // the key drops volatile query strings of ad iframes so runs can be matched
      const key = el.tagName + "|" + String(src).replace(/[?#].*$/, "").slice(0, 200) + (el.id ? "#" + el.id : "");
      return { key, w: Math.round(r.width), h: Math.round(r.height), visible: vis(el), ad };
    }).filter((m) => m.key.length > 6);
  }, [IAB, [...pgl]], []);
}
function elementScore(baseInv, extInv) {
  const ext = new Map(); for (const m of extInv) if (!ext.has(m.key) || m.visible) ext.set(m.key, m);
  let tp = 0, fp = 0, fn = 0, tn = 0; const missed = [], wrong = [];
  const seen = new Set();
  for (const m of baseInv) {
    if (!m.visible || seen.has(m.key)) continue;
    seen.add(m.key);
    const e = ext.get(m.key);
    const removed = !e || !e.visible;
    if (m.ad) { removed ? tp++ : (fn++, missed.push(`${m.key} ${m.w}x${m.h}`)); }
    else { removed ? (fp++, wrong.push(`${m.key} ${m.w}x${m.h}`)) : tn++; }
  }
  return { ...metrics(tp, fp, fn, tn), missed, wrong };
}

// ---------------- run ----------------
const report = { when: new Date().toISOString(), method: "baseline (no extension) vs extension; items blocked/unreachable in the baseline are excluded", sites: {} };
async function section(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  process.stdout.write(`${name} ... `);
  try { await fn(); } catch (e) { (report.errors ||= {})[name] = String(e).split(/\r?\n/)[0]; console.log("FAILED", String(e).split(/\r?\n/)[0]); }
  const m = report.sites[name]?.metrics;
  if (m) console.log(`P=${m.precision} R=${m.recall} F1=${m.f1} Acc=${m.accuracy} (tp ${m.tp} fp ${m.fp} fn ${m.fn} tn ${m.tn})`);
  writeFileSync(join(OUT, "testsites_report.json"), JSON.stringify(report, null, 2));
}

const base = await launch({ withExtension: false });
const ext = await launch({ withExtension: true });

// 1 ─ Turtlecute: 130 ad/tracker host probes + cosmetic + first-party ad-script tests
await section("turtlecute", async () => {
  const URL_ = "https://adblock.turtlecute.org/";
  const b = await load(base.context, URL_), e = await load(ext.context, URL_);
  const targets = await safeEval(b.page, () => [...document.querySelectorAll("#test div.test")].map((t) => ({
    group: t.closest(".grid")?.id || "", provider: t.id, hosts: [...t.querySelectorAll("span:not(.test_collapse)")].map((s) => s.textContent.trim()).filter((h) => /\./.test(h)) })), undefined, []);
  const cls = (p) => safeEval(p, () => ["ct_static", "ct_dynamic", "sfa_1", "sfa_2"].map((id) => document.getElementById(id)?.className || ""), undefined, []);
  const [bc, ec] = [await cls(b.page), await cls(e.page)];
  const siteSummary = await safeEval(e.page, () => (document.body.innerText.match(/Total:\s*\d+[\s\S]{0,60}?not blocked/) || [""])[0].replace(/\s+/g, " "), undefined, "");
  await shot(b.page, "turtlecute_baseline.png"); await shot(e.page, "turtlecute_extension.png");
  const items = [], targetHosts = new Set();
  for (const t of targets) for (const h of t.hosts) {
    targetHosts.add(h);
    const bs = hostStatus(b.reqs, h), es = hostStatus(e.reqs, h);
    items.push({ group: t.group, provider: t.provider, host: h, baseline: bs, extension: es, scored: bs === "ok", blocked: es === "blocked" || (bs === "ok" && es === "none") });
  }
  const passed = (c) => /_bg-green/.test(c || "");
  const cos = ["ct_static", "ct_dynamic", "sfa_1", "sfa_2"].map((id, i) => ({ id, kind: i < 2 ? "cosmetic (element)" : "first-party ad script (URL)", baselinePassed: passed(bc[i]), extensionPassed: passed(ec[i]) }));
  const scored = items.filter((i) => i.scored), cosScored = cos.filter((c) => !c.baselinePassed);
  const infra = infraScore(b.reqs, e.reqs, (r) => !onList(targetHosts, r.host) && !/\/(widget\/ads|pagead)\.js/.test(r.url) && (siteOf(r.host) === "turtlecute.org" || INFRA_CDN.test(r.host)));
  const tp = scored.filter((i) => i.blocked).length + cosScored.filter((c) => c.extensionPassed).length;
  const fn = scored.length - scored.filter((i) => i.blocked).length + cosScored.filter((c) => !c.extensionPassed).length;
  const byGroup = {};
  for (const i of scored) { const g = (byGroup[i.group] ||= { scored: 0, blocked: 0 }); g.scored++; if (i.blocked) g.blocked++; }
  report.sites.turtlecute = {
    url: URL_, metrics: metrics(tp, infra.fp, fn, infra.tn), siteOwnSummary: siteSummary, byGroup, cosmeticAndScriptTests: cos,
    missed: scored.filter((i) => !i.blocked).map((i) => `${i.provider}: ${i.host}`),
    excludedUnreachableWithoutExtension: items.filter((i) => !i.scored).map((i) => `${i.host} (${i.baseline})`),
    infrastructureBlocked: infra.blocked,
  };
  await closeAll(b.page, e.page);
});

// 2 ─ Super Adblock Test: 482 host probes across ads / analytics / trackers / telemetry / consent / affiliate
await section("superadblocktest", async () => {
  const URL_ = "https://superadblocktest.com/";
  const start = async (p) => {
    await p.waitForTimeout(2000);
    await p.getByText(/start test/i).first().click({ timeout: 15000 });
    for (let i = 0; i < 60; i++) {
      await p.waitForTimeout(3000);
      const done = await p.evaluate(() => { const m = document.body.innerText.match(/(\d+)\s*of\s*(\d+)\s*checks complete/i); return !m || m[1] === m[2]; });
      const pending = await p.evaluate(() => document.querySelectorAll(".adblockHostDiv.is-testing:not([data-status])").length);
      if (done && pending === 0 && i > 3) break;
    }
  };
  const read = (p) => safeEval(p, () => [...document.querySelectorAll(".adblockHostDiv")].map((d) => ({ host: d.dataset.label, category: d.dataset.category, group: d.dataset.group, status: d.dataset.status })), undefined, []);
  const b = await load(base.context, URL_, { before: start, wait: 3000, scroll: false });
  const e = await load(ext.context, URL_, { before: start, wait: 3000, scroll: false });
  const [bs, es] = [await read(b.page), await read(e.page)];
  const siteScore = await safeEval(e.page, () => (document.body.innerText.match(/OVERALL PROTECTION SCORE\s*(\d+%)/i) || [])[1] || "", undefined, "");
  await shot(b.page, "superadblocktest_baseline.png"); await shot(e.page, "superadblocktest_extension.png");
  const em = new Map(es.map((x) => [x.host, x.status]));
  const rows = bs.map((x) => ({ ...x, baseline: x.status, extension: em.get(x.host) }));
  const scored = rows.filter((r) => r.baseline === "accessible");
  const tp = scored.filter((r) => r.extension === "blocked").length, fn = scored.length - tp;
  const probeHosts = new Set(rows.map((r) => r.host));
  const infra = infraScore(b.reqs, e.reqs, (r) => !onList(probeHosts, r.host) && (siteOf(r.host) === "superadblocktest.com" || INFRA_CDN.test(r.host)));
  const byCategory = {};
  for (const r of scored) { const c = (byCategory[r.category] ||= { scored: 0, blocked: 0 }); c.scored++; if (r.extension === "blocked") c.blocked++; }
  for (const c of Object.values(byCategory)) c.recall = +(c.blocked / c.scored).toFixed(3);
  report.sites.superadblocktest = {
    url: URL_, metrics: metrics(tp, infra.fp, fn, infra.tn), siteOwnScore: siteScore, probes: rows.length, byCategory,
    missed: scored.filter((r) => r.extension !== "blocked").map((r) => `${r.category}/${r.group}: ${r.host}`),
    excludedBlockedWithoutExtension: rows.filter((r) => r.baseline !== "accessible").map((r) => `${r.host} (${r.baseline})`),
    infrastructureBlocked: infra.blocked,
  };
  await closeAll(b.page, e.page);
});

// 3 ─ AdBlock Tester: the site's own labelled checks (script loading / execution / block visibility)
await section("adblock-tester", async () => {
  const URL_ = "https://adblock-tester.com/";
  const read = (p) => safeEval(p, () => [...document.querySelectorAll("b.status[data-status]")].map((s) => {
    const card = s.closest("ol")?.parentElement;
    return { service: (card?.querySelector("h3,h4,h5,strong,.title")?.textContent || card?.textContent || "").trim().split("\n")[0].slice(0, 40), check: s.closest("li")?.querySelector(".name")?.textContent.replace(/[:\s ]+$/, "").trim(), status: s.dataset.status };
  }), undefined, []);
  const b = await load(base.context, URL_, { wait: 12000 }), e = await load(ext.context, URL_, { wait: 12000 });
  const [bs, es] = [await read(b.page), await read(e.page)];
  const score = await safeEval(e.page, () => (document.body.innerText.match(/\b(\d{1,3})\s*\/\s*100\b/) || [])[0] || "", undefined, "");
  await shot(b.page, "adblock-tester_baseline.png"); await shot(e.page, "adblock-tester_extension.png");
  const pass = (s) => s === "blocked" || s === "likelyBlocked";
  const rows = es.map((x, i) => ({ ...x, baselinePassed: pass(bs[i]?.status), extensionPassed: pass(x.status) }));
  const scored = rows.filter((r) => !r.baselinePassed);
  const tp = scored.filter((r) => r.extensionPassed).length, fn = scored.length - tp;
  // negatives: the site's own non-bait files + common CDNs. Its bait banners (/banners/..ads..) are targets.
  const infra = infraScore(b.reqs, e.reqs, (r) => (siteOf(r.host) === "adblock-tester.com" && !/banner|[\/_.-]ads?[\/_.-]|advert/i.test(r.url)) || INFRA_CDN.test(r.host));
  report.sites["adblock-tester"] = {
    url: URL_, metrics: metrics(tp, infra.fp, fn, infra.tn), siteOwnScore: score, checks: rows,
    missed: scored.filter((r) => !r.extensionPassed).map((r) => `${r.service} / ${r.check} (${r.status})`),
    excludedPassedWithoutExtension: rows.filter((r) => r.baselinePassed).map((r) => `${r.service} / ${r.check}`),
    infrastructureBlocked: infra.blocked,
  };
  await closeAll(b.page, e.page);
});

// 4 ─ Can You Block It: simple (self-hosted ads), extreme, and the advanced per-format pages
const CYBI = [
  ["simple", "https://canyoublockit.com/testing/"],
  ["extreme", "https://canyoublockit.com/extreme-test/"],
  ["web-banners", "https://canyoublockit.com/advanced-adblocker-test/web-banners/"],
  ["native-ads", "https://canyoublockit.com/advanced-adblocker-test/native-ads/"],
  ["pop-under-ads", "https://canyoublockit.com/advanced-adblocker-test/pop-under-ads/"],
  ["push-notification-ads", "https://canyoublockit.com/advanced-adblocker-test/push-notification-ads/"],
];
for (const [name, URL_] of CYBI) {
  await section(`canyoublockit/${name}`, async () => {
    const b = await load(base.context, URL_), e = await load(ext.context, URL_);
    const [bi, ei] = [await mediaInventory(b.page), await mediaInventory(e.page)];
    await shot(b.page, `canyoublockit_${name}_baseline.png`); await shot(e.page, `canyoublockit_${name}_extension.png`);
    // request level: third-party hosts on Peter Lowe's ad-server list (independent oracle) are positives;
    // the site's own files and common CDNs are negatives; everything else is listed but not scored.
    const em = new Map(e.reqs.map((r) => [r.url, r]));
    let tp = 0, fn = 0; const missed = [], unscored = new Set();
    for (const r of b.reqs) {
      if (r.status !== "ok") continue;
      if (siteOf(r.host) !== "canyoublockit.com" && onList(pgl, r.host)) {
        const x = em.get(r.url); const blocked = !x || x.status === "blocked";
        blocked ? tp++ : (fn++, missed.push(r.url.slice(0, 120)));
      } else if (siteOf(r.host) !== "canyoublockit.com" && !INFRA_CDN.test(r.host)) unscored.add(`${r.host}:${(em.get(r.url)?.status) || "not requested"}`);
    }
    // the site's own ad code (banners, self-hosted pop-under/popup plugins) is a test target, not infrastructure
    const infra = infraScore(b.reqs, e.reqs, (r) => (siteOf(r.host) === "canyoublockit.com" && !/[\/_.-]ads?[\/_.-]|banner|advert|popunder|pop-under|popup/i.test(r.url)) || INFRA_CDN.test(r.host));
    const req = metrics(tp, infra.fp, fn, infra.tn);
    const el = elementScore(bi, ei);
    report.sites[`canyoublockit/${name}`] = {
      url: URL_, metrics: addM(req, el), requestLevel: req, elementLevel: { ...el, missed: undefined, wrong: undefined },
      missedRequests: missed, missedAdElements: el.missed, contentElementsRemoved: el.wrong, infrastructureBlocked: infra.blocked,
      unscoredThirdPartyHosts: [...unscored].slice(0, 40),
    };
    await closeAll(b.page, e.page);
    for (const p of ext.context.pages().slice(1)) await closeAll(p); // popunders, if any survived
    for (const p of base.context.pages().slice(1)) await closeAll(p);
  });
}

// 5 ─ BlockAds (FiveFilters): does the page detect an ad blocker?
await section("blockads.fivefilters", async () => {
  const URL_ = "https://blockads.fivefilters.org/";
  const b = await load(base.context, URL_), e = await load(ext.context, URL_);
  const detected = (p) => safeEval(p, () => !/No ad blocking detected/i.test(document.body.innerText), undefined, false);
  const [bd, ed] = [await detected(b.page), await detected(e.page)];
  const text = await safeEval(e.page, () => document.body.innerText.replace(/\s+/g, " ").slice(0, 160), undefined, "");
  await shot(e.page, "fivefilters_extension.png");
  const infra = infraScore(b.reqs, e.reqs, (r) => siteOf(r.host) === "fivefilters.org" && !/ads?[\/_.-]|advert/i.test(r.url));
  const scored = !bd;
  report.sites["blockads.fivefilters"] = { url: URL_, metrics: metrics(scored && ed ? 1 : 0, infra.fp, scored && !ed ? 1 : 0, infra.tn), detectedWithoutExtension: bd, detectedWithExtension: ed, pageSays: text, infrastructureBlocked: infra.blocked };
  await closeAll(b.page, e.page);
});

// 6 ─ Raymond Hill's (uBlock Origin author) blocker test page
await section("raymondhill/tiles1", async () => {
  const URL_ = "https://raymondhill.net/ublock/tiles1.html";
  const b = await load(base.context, URL_, { wait: 10000 }), e = await load(ext.context, URL_, { wait: 10000 });
  const probe = (p) => safeEval(p, () => {
    const vis = (el) => { if (!el) return false; for (let x = el; x && x.nodeType === 1; x = x.parentElement) { const cs = getComputedStyle(x); if (cs.display === "none" || cs.visibility === "hidden") return false; } const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
    return { adslot: vis(document.getElementById("ADSLOT_1")), test4frame: vis(document.querySelector("#test4 iframe")) };
  }, undefined, {});
  const [bp, ep] = [await probe(b.page), await probe(e.page)];
  await shot(b.page, "raymondhill_baseline.png"); await shot(e.page, "raymondhill_extension.png");
  const st = (reqs, re) => { const rs = reqs.filter((r) => re.test(r.url)); return rs.some((r) => r.status === "blocked") ? "blocked" : rs.some((r) => r.status === "ok") ? "ok" : rs.length ? "failed" : "none"; };
  const adFrame = { baseline: st(b.reqs, /ad\.html\?something/), extension: st(e.reqs, /ad\.html\?something/) };
  // test3: ad requests made inside the somethingawful.com iframe (oracle: Peter Lowe's list)
  const adReq = (reqs) => reqs.filter((r) => onList(pgl, r.host));
  const saBase = adReq(b.reqs).filter((r) => r.status === "ok").map((r) => r.url);
  const saExtOk = new Set(adReq(e.reqs).filter((r) => r.status === "ok").map((r) => r.url));
  // test4: the clean page must not lose any request
  const pbBase = b.reqs.filter((r) => /prism-break\.org/.test(r.host) && r.status === "ok").map((r) => r.url);
  const pbExt = new Map(e.reqs.filter((r) => /prism-break\.org/.test(r.host)).map((r) => [r.url, r.status]));
  let tp = 0, fp = 0, fn = 0, tn = 0; const rows = [];
  const pos = (name, scoredFlag, ok) => { if (!scoredFlag) { rows.push({ name, result: "excluded (blocked without extension)" }); return; } ok ? tp++ : fn++; rows.push({ name, result: ok ? "PASS" : "FAIL" }); };
  pos("test1: network-blocked ad iframe (ad.html?...&ad_box_)", adFrame.baseline === "ok", adFrame.extension === "blocked" || adFrame.extension === "none");
  pos("test2: generic cosmetic #ADSLOT_1 hidden", bp.adslot === true, ep.adslot === false);
  for (const u of saBase) { const ok = !saExtOk.has(u); ok ? tp++ : fn++; if (!ok) rows.push({ name: "test3: ad request inside forum iframe not blocked", url: u }); }
  rows.push({ name: `test3: forum iframe ad requests (${saBase.length} in baseline)`, blocked: saBase.filter((u) => !saExtOk.has(u)).length });
  for (const u of pbBase) { const blocked = pbExt.get(u) === "blocked"; blocked ? fp++ : tn++; if (blocked) rows.push({ name: "test4: clean page request blocked (FALSE POSITIVE)", url: u }); }
  if (bp.test4frame) { ep.test4frame ? tn++ : fp++; rows.push({ name: "test4: clean page iframe still visible", result: ep.test4frame ? "PASS" : "FAIL" }); }
  report.sites["raymondhill/tiles1"] = { url: URL_, metrics: metrics(tp, fp, fn, tn), rows, cleanPageRequests: pbBase.length };
  await closeAll(b.page, e.page);
});

// 7 ─ Raymond Hill's popup tests. They require a user filter for example.com/AdHandler.aspx; here that is
//     emulated by putting example.com on the extension's own block list (Block this site).
await section("raymondhill/popup", async () => {
  const URL_ = "https://raymondhill.net/ublock/popup.html";
  const sw = ext.worker();
  await sw.evaluate(() => chrome.storage.local.set({ blocked: ["example.com"] }));
  await new Promise((r) => setTimeout(r, 1000));
  const page = await ext.context.newPage();
  await page.goto(URL_, { waitUntil: "load" }).catch(() => {});
  const labels = ["direct url tab", "direct url popup", "about:blank", "simple redirect url popup", "multi redirect url popup"];
  let tp = 0, fn = 0; const rows = [];
  for (const label of labels) {
    const before = ext.context.pages().length;
    await page.getByRole("button", { name: label, exact: true }).click().catch(() => {});
    await page.waitForTimeout(4000);
    const extra = ext.context.pages().filter((p) => p !== page && p.url() !== "about:blank" || false);
    const opened = ext.context.pages().filter((p) => p !== page);
    const leftOpen = opened.filter((p) => !p.url().includes("/blocked.html"));
    // pass = the popup was closed, or never reached the ad URL (it shows the block page)
    const ok = leftOpen.length === 0;
    ok ? tp++ : fn++;
    rows.push({ test: label, result: ok ? "PASS" : "FAIL", tabsLeft: opened.map((p) => p.url().slice(0, 80)) });
    for (const p of opened) await closeAll(p);
    void before; void extra;
  }
  await sw.evaluate(() => chrome.storage.local.set({ blocked: [] }));
  report.sites["raymondhill/popup"] = { url: URL_, metrics: metrics(tp, 0, fn, 0), rows, note: "example.com placed on the user block list to stand in for the page's required custom filter" };
  await closeAll(page);
});

// 8 ─ d3ward Toolz AdBlock test (archived upstream; recorded so the gap is visible)
await section("d3ward", async () => {
  const p = await base.context.newPage();
  await p.goto("https://d3ward.github.io/toolz/adblock.html", { waitUntil: "domcontentloaded" }).catch(() => {});
  const archived = await safeEval(p, () => /no longer maintained|archived/i.test(document.body.innerText) && !document.querySelector("#test, .test"), undefined, true);
  report.sites.d3ward = { url: "https://d3ward.github.io/toolz/adblock.html", status: archived ? "unavailable: the project is archived and the test page no longer runs tests" : "available" };
  await closeAll(p);
});

// 9 ─ Malicious-site test pages (Google Safe Browsing / AMTSO). These test reputation services.
await section("security-test-pages", async () => {
  const tests = [
    ["Safe Browsing phishing test", "https://testsafebrowsing.appspot.com/s/phishing.html", true],
    ["Safe Browsing malware test", "https://testsafebrowsing.appspot.com/s/malware.html", true],
    ["Safe Browsing unwanted software test", "https://testsafebrowsing.appspot.com/s/unwanted.html", true],
    ["AMTSO phishing test page", "https://www.amtso.org/check-desktop-phishing-page/", true],
    ["Safe Browsing test index (benign)", "https://testsafebrowsing.appspot.com/", false],
    ["AMTSO features check index (benign)", "https://www.amtso.org/security-features-check/", false],
  ];
  const p = await ext.context.newPage();
  let tp = 0, fp = 0, fn = 0, tn = 0; const rows = [];
  for (const [name, url, bad] of tests) {
    try { await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }); } catch {}
    await p.waitForTimeout(1500);
    const blocked = p.url().includes("/blocked.html");
    if (bad) blocked ? tp++ : fn++; else blocked ? fp++ : tn++;
    rows.push({ name, url, bad, blocked });
  }
  report.sites["security-test-pages"] = { metrics: metrics(tp, fp, fn, tn), rows, note: "Test URLs for reputation services (Google Safe Browsing). The extension uses public malware/phishing host lists, which do not contain these synthetic test URLs; Chrome's built-in Safe Browsing covers them." };
  await closeAll(p);
});

await base.close();
await ext.close();

// ---------------- combined ----------------
const adSites = Object.entries(report.sites).filter(([k, v]) => v.metrics && k !== "security-test-pages");
report.combined_ad_tracker_test_sites = addM(...adSites.map(([, v]) => v.metrics));
report.table = Object.fromEntries(Object.entries(report.sites).filter(([, v]) => v.metrics).map(([k, v]) => [k, { P: v.metrics.precision, R: v.metrics.recall, F1: v.metrics.f1, Acc: v.metrics.accuracy, tp: v.metrics.tp, fp: v.metrics.fp, fn: v.metrics.fn, tn: v.metrics.tn }]));
writeFileSync(join(OUT, "testsites_report.json"), JSON.stringify(report, null, 2));
console.table(report.table);
console.log("COMBINED (ad/tracker test sites):", report.combined_ad_tracker_test_sites);
