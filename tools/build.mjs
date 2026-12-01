// Compiles upstream filter lists into the extension's data files.
//
//   node tools/build.mjs            (expects lists in build/lists, see tools/fetch_lists.mjs)
//
// Outputs (all under extension/):
//   rules/l1_sites.json     DNR: whole bad websites (ads/trackers, adult, malware, phishing hosts)
//   rules/l2_urls.json      DNR: bad URLs/endpoints on otherwise good websites (EasyList/EasyPrivacy URL patterns)
//   data/hosts.json         host sets per category (used by the background worker for element + popup checks)
//   data/cosmetic.json      element hiding selectors (generic + per-site + exceptions)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { convertFilter } from "@eyeo/abp2dnr";
import { chromium } from "playwright";
import { oracleAdditions } from "./oracle_candidates.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LISTS = join(ROOT, "build", "lists");
const EXT = join(ROOT, "extension");

// Priorities. Higher wins. abp2dnr uses 1000 (block) .. ~ 3000 (allow/allowAllRequests).
export const PRIORITY = { CATEGORY_SUBRESOURCE: 9000, CATEGORY_MAIN_FRAME: 9001 };

const read = async (name) => (await readFile(join(LISTS, name), "utf8")).split(/\r?\n/);
const HOST_RE = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{1,62}$/;

// ---------- hosts files ----------
async function readHosts(name) {
  const out = new Set();
  for (let line of await read(name)) {
    line = line.replace(/#.*/, "").trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const host = (parts.length > 1 ? parts[1] : parts[0]).toLowerCase().replace(/\.$/, "");
    if (["localhost", "localhost.localdomain", "local", "broadcasthost", "0.0.0.0"].includes(host)) continue;
    if (HOST_RE.test(host)) out.add(host.replace(/^www\./, ""));
  }
  return out;
}

async function readAllowlist() {
  try {
    const lines = (await readFile(join(ROOT, "tools", "allowlist.txt"), "utf8")).split(/\r?\n/);
    return new Set(lines.map((l) => l.replace(/#.*/, "").trim().toLowerCase()).filter(Boolean));
  } catch { return new Set(); }
}

// ---------- ABP network filters ----------
const COSMETIC_SEP = /#@?[$?%]?#|#@?\$\?#/;
const DOMAIN_ONLY_RE = /^(@@)?\|\|([a-z0-9][a-z0-9.-]*[a-z0-9])\^(?:\$(.*))?$/;

function isCosmetic(line) {
  return /^[^\/|@$]*#@?[$?%]?#/.test(line) || /^[^\/|@$]*#@?\$\?#/.test(line);
}

async function compileNetwork(lines, stats) {
  const merged = new Map(); // key -> {rule, domains:Set}
  const patternRules = [];
  const popupHosts = new Set();
  const adHosts = new Set();
  const allowedHosts = new Set();
  let regexCount = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("!") || line.startsWith("[")) continue;
    if (isCosmetic(line)) continue;

    const opts = (line.match(/\$([^$]*)$/) || [, ""])[1].split(",").map((s) => s.trim()).filter(Boolean);
    if (opts.includes("popup")) {
      const m = line.match(DOMAIN_ONLY_RE);
      if (m && !m[1]) popupHosts.add(m[2]);
      if (opts.length === 1 || opts.every((o) => ["popup", "third-party", "3p"].includes(o))) { stats.popupOnly++; continue; }
    }

    let rules;
    try { rules = await convertFilter(line); } catch { stats.convertErrors++; continue; }
    if (!rules || rules.length === 0) { stats.unsupported++; continue; }

    const dm = line.match(DOMAIN_ONLY_RE);
    for (const rule of rules) {
      const c = rule.condition || {};
      const isMergeable = dm && c.urlFilter === `||${dm[2]}^` && !c.regexFilter;
      if (isMergeable) {
        const { urlFilter, ...rest } = c;
        const key = JSON.stringify({ a: rule.action, p: rule.priority, c: rest });
        if (!merged.has(key)) merged.set(key, { action: rule.action, priority: rule.priority, cond: rest, domains: new Set() });
        merged.get(key).domains.add(dm[2]);
        if (rule.action.type === "block" && !c.initiatorDomains && !c.resourceTypes) adHosts.add(dm[2]);
        if (rule.action.type !== "block") allowedHosts.add(dm[2]);
      } else {
        if (c.regexFilter) regexCount++;
        patternRules.push(rule);
      }
    }
  }

  const siteRules = [];
  for (const { action, priority, cond, domains } of merged.values()) {
    siteRules.push({ priority, action, condition: { ...cond, requestDomains: [...domains].sort() } });
  }
  for (const h of allowedHosts) adHosts.delete(h);
  stats.regexRules = regexCount;
  return { siteRules, patternRules, popupHosts, adHosts };
}

// ---------- ABP cosmetic filters ----------
const PROCEDURAL = /:-abp-|:has-text\(|:xpath\(|:style\(|:upward\(|:remove\(|:matches-css|:min-text-length|:watch-attr|:others\(|:matches-path|:matches-attr|:contains\(|:if\(|:if-not\(|:nth-ancestor|:remove-attr|:remove-class|:matches-media|:-ext-/;

function parseCosmetic(lines) {
  const generic = new Set();
  const specific = {}; // domain -> Set(selectors)
  const exceptions = {}; // domain -> Set(selectors)  (#@#)
  const negated = {}; // domain -> Set(selectors) (~domain on a generic rule)
  const generichide = new Set();
  const add = (map, d, s) => ((map[d] ||= new Set()).add(s));

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("!")) continue;
    const ex = line.match(/^@@\|\|([a-z0-9.-]+)\^\$(.*)$/);
    if (ex) {
      const o = ex[2].split(",");
      if (o.includes("generichide") || o.includes("elemhide") || o.includes("ghide") || o.includes("ehide")) generichide.add(ex[1]);
      continue;
    }
    const m = line.match(/^([^#]*)(##|#@#)(.+)$/);
    if (!m) continue;
    const [, domainsPart, sep, selector] = m;
    if (selector.startsWith("+js(") || selector.startsWith("^") || PROCEDURAL.test(selector)) continue;
    const domains = domainsPart ? domainsPart.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean) : [];
    if (domains.some((d) => d.includes("*") || d.includes("/"))) continue;
    const pos = domains.filter((d) => !d.startsWith("~"));
    const neg = domains.filter((d) => d.startsWith("~")).map((d) => d.slice(1));
    if (sep === "#@#") {
      for (const d of pos.length ? pos : ["*"]) add(exceptions, d, selector);
      continue;
    }
    if (pos.length === 0) {
      generic.add(selector);
      for (const d of neg) add(negated, d, selector);
    } else {
      for (const d of pos) add(specific, d, selector);
      for (const d of neg) add(negated, d, selector);
    }
  }
  // A "#@#sel" with no domain disables the generic selector everywhere.
  if (exceptions["*"]) { for (const s of exceptions["*"]) generic.delete(s); delete exceptions["*"]; }
  return { generic, specific, exceptions, negated, generichide };
}

async function validateSelectors(selectors) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent("<!doctype html><html><body></body></html>");
  const valid = await page.evaluate((list) => list.filter((s) => {
    try { document.querySelector(s); return true; } catch { return false; }
  }), [...selectors]);
  await browser.close();
  return new Set(valid);
}

const toSortedObj = (map, valid) => Object.fromEntries(
  Object.entries(map).sort(([a], [b]) => a.localeCompare(b))
    .map(([d, set]) => [d, [...set].filter((s) => !valid || valid.has(s)).sort()])
    .filter(([, arr]) => arr.length));

// ---------- main ----------
async function main() {
  const stats = { convertErrors: 0, unsupported: 0, popupOnly: 0 };
  const allow = await readAllowlist();

  const easylist = await read("easylist.txt");
  const easyprivacy = await read("easyprivacy.txt");
  const extra = (await readFile(join(ROOT, "tools", "extra_filters.txt"), "utf8")).split(/\r?\n/);
  const optional = async (name) => { try { return await read(name); } catch { stats[`missing_${name}`] = true; return []; } };
  const uboPrivacy = await optional("ubo_privacy.txt");

  console.log("compiling network filters (EasyList + EasyPrivacy + uBlock Privacy) ...");
  const net = await compileNetwork([...easylist, ...easyprivacy, ...uboPrivacy, ...extra], stats);

  console.log("reading category host lists ...");
  const adult = new Set([...(await readHosts("porn_hosts.txt")), ...(await readHosts("porn_clef.txt"))]);
  // Popular adult domains confirmed by two independent signals (second list + explicit domain name).
  try {
    const top = (await read("tranco.csv")).map((l) => l.split(",")[1]).filter(Boolean);
    const extraAdult = oracleAdditions((await read("oracle_porn.txt")).join("\n"), adult, top);
    for (const d of extraAdult) adult.add(d);
    stats.adultFromOracle = extraAdult.length;
  } catch { stats.adultFromOracle = "skipped (oracle_porn.txt / tranco.csv missing)"; }
  const malware = await readHosts("malware_hosts.txt");
  const phishing = await readHosts("phishing_hosts.txt");
  for (const set of [adult, malware, phishing, net.adHosts]) for (const h of allow) set.delete(h);

  // Whole-site category rules: navigation -> block page, everything else -> blocked.
  const categoryRules = [];
  const cats = { adult, malware, phishing };
  for (const [cat, set] of Object.entries(cats)) {
    const domains = [...set].sort();
    categoryRules.push({
      priority: PRIORITY.CATEGORY_MAIN_FRAME,
      action: { type: "redirect", redirect: { extensionPath: `/blocked.html?level=1&cat=${cat}` } },
      condition: { requestDomains: domains, resourceTypes: ["main_frame"] },
    });
    categoryRules.push({
      priority: PRIORITY.CATEGORY_SUBRESOURCE,
      action: { type: "block" },
      condition: {
        requestDomains: domains,
        resourceTypes: ["sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "media", "websocket", "webtransport", "webbundle", "other"],
      },
    });
  }
  // AdGuard DNS filter: ad / tracker / telemetry hosts that browser lists (EasyList) do not cover.
  // Applied to THIRD-PARTY subresources only (never to navigation, never first-party), at the same priority as
  // EasyList blocks so EasyList's own exception rules still win.
  const dnsLines = await optional("adguard_dns.txt");
  const dnsBlock = new Set(), dnsAllow = new Set();
  for (const l of dnsLines) {
    let m = l.match(/^\|\|([a-z0-9._-]+)\^$/);
    if (m) { dnsBlock.add(m[1]); continue; }
    m = l.match(/^@@\|\|([a-z0-9._-]+)\^/);
    if (m) dnsAllow.add(m[1]);
  }
  const covered = (d) => { const p = d.split("."); for (let i = 0; i < p.length - 1; i++) { const s = p.slice(i).join("."); if (net.adHosts.has(s) || adult.has(s) || malware.has(s) || phishing.has(s)) return true; } return false; };
  const dnsDomains = [...dnsBlock].filter((d) => !dnsAllow.has(d) && !allow.has(d) && !covered(d)).sort();
  stats.adguardDnsAdded = dnsDomains.length;
  if (dnsDomains.length) {
    categoryRules.push({
      priority: 1000,
      action: { type: "block" },
      condition: {
        requestDomains: dnsDomains, domainType: "thirdParty",
        resourceTypes: ["sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "media", "websocket", "webtransport", "webbundle", "other"],
      },
    });
    for (const d of dnsDomains) net.adHosts.add(d);
  }

  // Allowlisted hosts must also be removed from the merged EasyList domain rules.
  for (const r of net.siteRules) r.condition.requestDomains = r.condition.requestDomains.filter((d) => !allow.has(d));

  let id = 1;
  const l1 = [...categoryRules, ...net.siteRules.filter((r) => r.condition.requestDomains.length)].map((r) => ({ id: id++, ...r }));
  id = 1;
  const l2 = net.patternRules.map((r) => ({ id: id++, ...r }));

  console.log("parsing cosmetic filters ...");
  const cos = parseCosmetic([...easylist, ...easyprivacy, ...extra]);
  const allSel = new Set([...cos.generic]);
  for (const m of [cos.specific, cos.exceptions, cos.negated]) for (const set of Object.values(m)) for (const s of set) allSel.add(s);
  console.log(`validating ${allSel.size} selectors in Chromium ...`);
  const valid = await validateSelectors(allSel);
  stats.invalidSelectors = allSel.size - valid.size;

  const cosmetic = {
    generic: [...cos.generic].filter((s) => valid.has(s)).sort(),
    specific: toSortedObj(cos.specific, valid),
    exceptions: toSortedObj(cos.exceptions, valid),
    negated: toSortedObj(cos.negated, valid),
    generichide: [...cos.generichide].sort(),
  };

  // Ad networks that serve ONLY adult sites (EasyList's adult_adservers sections). A page that embeds one of
  // them is an adult page: used as a page-level signal (Level 2), independent of the page's language.
  // Plus the large adult-only networks that EasyList files under its general ad-server section. Networks that
  // also serve mainstream sites (e.g. ExoClick, TrafficStars) are deliberately NOT included.
  const adultAds = new Set(["trafficjunky.net", "trafficjunky.com", "juicyads.com", "ero-advertising.com"]);
  let inAdultSection = false;
  for (const l of easylist) {
    if (l.startsWith("! *** ")) inAdultSection = /easylist_adult\/adult_adservers/.test(l);
    const m = inAdultSection && l.match(/^\|\|([a-z0-9.-]+)\^/);
    if (m && !allow.has(m[1])) adultAds.add(m[1]);
  }

  const hosts = {
    adultAds: [...adultAds].sort(),
    ads: [...net.adHosts].sort(),
    adult: [...adult].sort(),
    malware: [...malware].sort(),
    phishing: [...phishing].sort(),
    popup: [...net.popupHosts].filter((h) => !allow.has(h)).sort(),
  };

  await mkdir(join(EXT, "rules"), { recursive: true });
  await mkdir(join(EXT, "data"), { recursive: true });
  await writeFile(join(EXT, "rules", "l1_sites.json"), JSON.stringify(l1));
  await writeFile(join(EXT, "rules", "l2_urls.json"), JSON.stringify(l2));
  await writeFile(join(EXT, "data", "hosts.json"), JSON.stringify(hosts));
  await writeFile(join(EXT, "data", "cosmetic.json"), JSON.stringify(cosmetic));

  const summary = {
    built: new Date().toISOString(),
    l1Rules: l1.length,
    l1Domains: l1.reduce((n, r) => n + r.condition.requestDomains.length, 0),
    l2Rules: l2.length,
    hosts: Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, v.length])),
    cosmetic: {
      generic: cosmetic.generic.length,
      specificSites: Object.keys(cosmetic.specific).length,
      exceptionSites: Object.keys(cosmetic.exceptions).length,
      generichide: cosmetic.generichide.length,
    },
    ...stats,
  };
  await writeFile(join(EXT, "data", "build_info.json"), JSON.stringify(summary, null, 2));
  console.log(summary);
}

main().catch((e) => { console.error(e); process.exit(1); });
