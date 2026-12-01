// Offline end-to-end suite: real Chromium + the real extension, every hostname mapped to a local HTTPS
// fixture server. Measures precision / recall / F1 at all three levels against known ground truth.
//
//   node tests/run_fixtures.mjs [--baseline]      (--baseline: run without the extension, sanity check)
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./lib/server.mjs";
import { launch, settle, prf } from "./lib/browser.mjs";
import { GOOD, GOOD_CDN, PARTNER, l2Pages, l3Page, GOOD_RESOURCES, BAD_THIRD_PARTY } from "./lib/fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "test-results");
mkdirSync(OUT, { recursive: true });
const BASELINE = process.argv.includes("--baseline");
const hostsData = JSON.parse(readFileSync(join(ROOT, "extension", "data", "hosts.json"), "utf8"));

// ---------- deterministic sampling ----------
let seed = 20261201;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const sample = (arr, n) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };

// ---------- Level 1 hosts ----------
const sets = Object.fromEntries(Object.entries(hostsData).map(([k, v]) => [k, new Set(v)]));
const listed = (h) => { const p = h.split("."); for (let i = 0; i < p.length - 1; i++) { const s = p.slice(i).join("."); if (sets.adult.has(s) || sets.malware.has(s) || sets.phishing.has(s)) return true; } return false; };
const tranco = readFileSync(join(ROOT, "build", "lists", "tranco.csv"), "utf8").split(/\r?\n/).map((l) => l.split(",")[1]).filter(Boolean);
const goodSites = [
  ...tranco.slice(0, 400).filter((d) => !listed(d) && !sets.ads.has(d)).slice(0, 150),
  // names containing "adult"/"sex"/"porn"/"ad"-like substrings that a keyword filter would wrongly block
  "adultswim.com", "sussex.ac.uk", "essex.gov.uk", "middlesex.edu", "dickssportinggoods.com", "expertsexchange.com",
  "therapistfinder.com", "analyticsvidhya.com", "adulteducation.org", "scunthorpe-united.co.uk", "cumlaude.org",
  "sextant-navigation.com", "pornographyresearch.org", "sexton-family.org", "advertising.org", "adventure.com",
];
const adultPopular = tranco.slice(0, 100000).filter((d) => sets.adult.has(d));
const badSites = [
  ...sample(adultPopular, 60).map((h) => ({ host: h, cat: "adult" })),
  ...sample(adultPopular, 10).map((h) => ({ host: "www." + h, cat: "adult" })),
  ...sample([...sets.malware], 40).map((h) => ({ host: h, cat: "malware" })),
  ...sample([...sets.phishing], 40).map((h) => ({ host: h, cat: "phishing" })),
];
const MALWARE_HOST = sample([...sets.malware], 1)[0];

// ---------- Level 2 bad URL patterns sampled from the compiled EasyList/EasyPrivacy ruleset ----------
function urlFromFilter(f, host) {
  if (!f || f.startsWith("||") || /:\/\//.test(f) || f.startsWith("|http")) return null;
  f = f.replace(/^\|/, "").replace(/\|$/, "").replace(/\*/g, "x").replace(/\^/g, "/");
  if (!f || f.length < 4) return null;
  return f.startsWith("/") ? `https://${host}${f}` : `https://${host}/p/x${f}`;
}
const l2rules = JSON.parse(readFileSync(join(ROOT, "extension", "rules", "l2_urls.json"), "utf8"));
const TYPES = ["script", "image", "xmlhttprequest", "sub_frame", "stylesheet"];
const candidates = l2rules.filter((r) => r.action.type === "block" && r.condition.urlFilter && !r.condition.regexFilter
  && !r.condition.requestDomains && !r.condition.initiatorDomains && !r.condition.excludedInitiatorDomains && !r.condition.excludedRequestDomains
  && (!r.condition.resourceTypes || r.condition.resourceTypes.some((t) => TYPES.includes(t))));
const BAD_L2 = sample(candidates, 400).map((r) => {
  const host = r.condition.domainType === "thirdParty" ? PARTNER : GOOD;
  const url = urlFromFilter(r.condition.urlFilter, host);
  const types = r.condition.resourceTypes ? r.condition.resourceTypes.filter((t) => TYPES.includes(t)) : [/\.js(\/|$|\?)/.test(url || "") ? "script" : "image"];
  return url && { type: types[0], url, rule: r.condition.urlFilter, ruleId: r.id };
}).filter(Boolean).slice(0, 80);

function resourceHtml(list) {
  return list.map(([type, url], i) => {
    const u = url.replace(/"/g, "&quot;");
    switch (type) {
      case "script": return `<script async src="${u}"></script>`;
      case "image": return `<img src="${u}" width="10" height="10" alt="">`;
      case "stylesheet": return `<link rel="stylesheet" href="${u}">`;
      case "font": return `<link rel="preload" as="font" crossorigin href="${u}">`;
      case "sub_frame": return `<iframe src="${u}" width="40" height="40"></iframe>`;
      case "xmlhttprequest": return `<script>fetch(${JSON.stringify(url)}).catch(()=>{})</script>`;
      default: return "";
    }
  }).join("\n");
}

// ---------- server ----------
const L2_PAGES = l2Pages();
const L3_HTML = l3Page().replace("%MALWARE%", MALWARE_HOST);
const RES_PAGE = (list) => `<!doctype html><html><head><title>resources</title></head><body><h1>Resources</h1>${resourceHtml(list)}</body></html>`;
// a host EasyList lists as a popup target but which is not itself an ad server (e.g. canyoublockit.com):
// closed when a page script pops it up, kept when the user clicks a link to it.
const POPUP_HOST = sample(hostsData.popup.filter((h) => !listed(h) && !sets.ads.has(h) && /[a-z]/.test(h)), 1)[0];
const POPUP_PAGE = `<!doctype html><html><head><title>popup test</title></head><body>
<button id="bad" onclick="window.open('https://${POPUP_HOST}/landing?campaign=1')">bad popup</button>
<button id="good" onclick="window.open('https://${GOOD}/article/economy')">good new tab</button>
<a id="userlink" target="_blank" href="https://${POPUP_HOST}/">a link the user clicks</a></body></html>`;

const server = await startServer((host, url) => {
  const path = url.pathname + url.search;
  if (host === GOOD) {
    const p = L2_PAGES.find((x) => x.path === path);
    if (p) return { body: p.html };
    if (path === "/l3/article") return { body: L3_HTML };
    if (path === "/l2/good-resources") return { body: RES_PAGE(GOOD_RESOURCES) };
    if (path === "/l2/bad-resources") return { body: RES_PAGE(BAD_L2.map((x) => [x.type, x.url])) };
    if (path === "/l1/bad-third-party") return { body: RES_PAGE(BAD_THIRD_PARTY) };
    if (path === "/popup") return { body: POPUP_PAGE };
  }
  return null;
});

const results = { mode: BASELINE ? "baseline (no extension)" : "extension", when: new Date().toISOString(), levels: {}, failures: {} };
const browser = await launch({ withExtension: !BASELINE, mapAllTo: server.port });
const page = await browser.context.newPage();
const isBlockPage = (u) => u.startsWith("chrome-extension://") && u.includes("/blocked.html");

async function visit(url) {
  try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 }); } catch (e) { /* redirects to the extension page can abort */ }
  await page.waitForTimeout(150);
  return page.url();
}

// ===== Level 1: navigation to websites =====
{
  const pairs = [], fails = [];
  for (const h of goodSites) {
    const final = await visit(`https://${h}/`);
    const blocked = isBlockPage(final);
    pairs.push({ truth: false, pred: blocked });
    if (blocked) fails.push({ host: h, truth: "good", final });
  }
  for (const { host, cat } of badSites) {
    const final = await visit(`https://${host}/some/page?x=1`);
    const blocked = isBlockPage(final);
    pairs.push({ truth: true, pred: blocked });
    if (!blocked) fails.push({ host, cat, truth: "bad", final });
  }
  results.levels["L1 websites (navigation)"] = prf(pairs);
  results.failures["L1 websites (navigation)"] = fails;
}

// ===== Level 1 (request level) + Level 2 (URL level): subresources =====
async function resourceRun(path, list, truth, label) {
  server.clear();
  await visit(`https://${GOOD}${path}`);
  await settle(page, 800);
  const pairs = [], fails = [];
  for (const item of list) {
    const url = Array.isArray(item) ? item[1] : item.url;
    const u = new URL(url);
    const reached = server.log.some((e) => e.host === u.hostname && e.path === u.pathname + u.search);
    pairs.push({ truth, pred: !reached });
    if (reached === truth) fails.push({ url, truth: truth ? "bad" : "good", blocked: !reached, rule: item.rule });
  }
  (results._res ||= {})[label] = (results._res[label] || []).concat(pairs);
  (results.failures[label] ||= []).push(...fails);
}
await resourceRun("/l1/bad-third-party", BAD_THIRD_PARTY, true, "L1 ad/tracker hosts (requests)");
await resourceRun("/l2/good-resources", GOOD_RESOURCES, false, "L1 ad/tracker hosts (requests)");
await resourceRun("/l2/bad-resources", BAD_L2, true, "L2 bad URLs on good sites (requests)");
await resourceRun("/l2/good-resources", GOOD_RESOURCES, false, "L2 bad URLs on good sites (requests)");
for (const [k, v] of Object.entries(results._res)) results.levels[k] = prf(v);
delete results._res;

// ===== Level 2: pages on a good website =====
{
  const pairs = [], fails = [];
  for (const p of L2_PAGES) {
    await visit(`https://${GOOD}${p.path}`);
    await settle(page, 1500);
    const blocked = isBlockPage(page.url());
    pairs.push({ truth: p.truth, pred: blocked });
    if (blocked !== p.truth) fails.push({ path: p.path, truth: p.truth ? "bad" : "good", blocked });
  }
  results.levels["L2 webpages (content)"] = prf(pairs);
  results.failures["L2 webpages (content)"] = fails;
}

// ===== Level 3: elements on a good page =====
{
  await visit(`https://${GOOD}/l3/article`);
  await settle(page, 2000);
  await page.screenshot({ path: join(OUT, `l3_article_${BASELINE ? "baseline" : "extension"}.png`), fullPage: true });
  const els = await page.evaluate(() => {
    const hidden = (el) => {
      if (!el.isConnected) return true;
      for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
        if (e.hasAttribute("data-mlwf-blur")) return true;
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.filter.includes("blur")) return true;
      }
      const r = el.getBoundingClientRect();
      return r.width < 2 || r.height < 2;
    };
    return [...document.querySelectorAll("[data-gt]")].map((el) => ({ truth: el.dataset.gt, kind: el.dataset.kind, hidden: hidden(el) }));
  });
  const pairs = els.map((e) => ({ truth: e.truth === "bad", pred: e.hidden }));
  results.levels["L3 page elements"] = prf(pairs);
  results.failures["L3 page elements"] = els.filter((e) => (e.truth === "bad") !== e.hidden);
  // L2 page must NOT be blocked just because one comment is explicit (checked in L2 pages too)
}

// ===== Popups =====
if (!BASELINE) {
  await visit(`https://${GOOD}/popup`);
  const tabsBefore = browser.context.pages().length;
  await page.click("#bad");
  await page.waitForTimeout(2500);
  const afterBad = browser.context.pages().length;
  await page.click("#good");
  await page.waitForTimeout(2500);
  const afterGood = browser.context.pages().length;
  await page.click("#userlink");
  await page.waitForTimeout(2500);
  const afterUser = browser.context.pages().length;
  results.levels["Popups (script ad popup closed; normal tab and user-clicked link kept)"] = prf([
    { truth: true, pred: afterBad === tabsBefore },
    { truth: false, pred: afterGood === afterBad },
    { truth: false, pred: afterUser === afterGood },
  ]);
  results.popupHost = POPUP_HOST;
  for (const p of browser.context.pages()) if (p !== page) await p.close();
}

// ===== Settings: trusted site and global switch =====
if (!BASELINE) {
  const sw = browser.worker();
  const countVisibleBad = async () => {
    await visit(`https://${GOOD}/l3/article`);
    await settle(page, 1500);
    return page.evaluate(() => [...document.querySelectorAll("[data-gt=bad]")].filter((el) => {
      for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === "none" || cs.filter.includes("blur")) return false; }
      return true;
    }).length);
  };
  await sw.evaluate(async (h) => chrome.storage.local.set({ trusted: [h] }), GOOD);
  await page.waitForTimeout(800);
  const trustedVisible = await countVisibleBad();
  await sw.evaluate(async () => chrome.storage.local.set({ trusted: [], enabled: false }));
  await page.waitForTimeout(800);
  const disabledFinal = await visit(`https://${badSites[0].host}/`);
  await sw.evaluate(async () => chrome.storage.local.set({ enabled: true, blocked: ["user-blocked-example.test"] }));
  await page.waitForTimeout(800);
  const userBlockFinal = await visit("https://user-blocked-example.test/");
  await sw.evaluate(async () => chrome.storage.local.set({ blocked: [] }));
  results.settings = {
    trustedSiteShowsEverything: trustedVisible > 0,
    disabledLetsBadSiteThrough: !isBlockPage(disabledFinal),
    userBlockListBlocks: isBlockPage(userBlockFinal),
  };
}

await browser.close();
await server.close();

const file = join(OUT, BASELINE ? "fixtures_baseline.json" : "fixtures_extension.json");
writeFileSync(file, JSON.stringify(results, null, 2));
console.log(`\n=== ${results.mode} ===`);
for (const [k, m] of Object.entries(results.levels)) {
  console.log(`${k.padEnd(48)} P=${m.precision.toFixed(3)} R=${m.recall.toFixed(3)} F1=${m.f1.toFixed(3)}  (tp ${m.tp} fp ${m.fp} fn ${m.fn} tn ${m.tn})`);
}
if (results.settings) console.log("settings:", results.settings);
const nf = Object.values(results.failures).reduce((n, a) => n + a.length, 0);
console.log(`failures: ${nf} (details in ${file})`);
