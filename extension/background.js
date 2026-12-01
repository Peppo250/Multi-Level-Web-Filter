// Multi-Level Web Filter — background service worker.
//
// Level 1 (website): static DNR ruleset rules/l1_sites.json blocks whole bad hosts (ad/tracker servers,
//   adult, malware, phishing). Navigations to adult/malware/phishing hosts are redirected to blocked.html.
// Level 2 (webpage): static DNR ruleset rules/l2_urls.json blocks bad URLs on good hosts (ad/tracking
//   endpoints). Content-level page checks (adult pages on good sites) are decided here from signals the
//   content script collects, and the tab is sent to blocked.html.
// Level 3 (element): element-hiding CSS (EasyList) is injected per frame; the content script asks this worker
//   which embedded media hosts are bad and which text blocks are explicit.
import { loadModel, score } from "./lib/textmodel.js";
import { matchHost, normalizeHost, isThirdParty, suffixes } from "./lib/hosts.js";
import { decidePage } from "./lib/policy.js";

const RULESETS = ["l1_sites", "l2_urls"];
const DYN = { TRUST: 1, USER_BLOCK_NAV: 2, USER_BLOCK_SUB: 3 };
const HELPER_CSS =
  "[data-mlwf-hide]{display:none!important}" +
  "[data-mlwf-blur]{filter:blur(9px)!important;user-select:none!important;pointer-events:none!important}";

// ---------- lazily loaded data ----------
let dataPromise = null;
function data() {
  dataPromise ||= (async () => {
    const get = async (p, fallback) => {
      try { return await (await fetch(chrome.runtime.getURL(p))).json(); } catch (e) {
        console.error(`[MLWF] could not load ${p}`, e);
        return fallback;
      }
    };
    const [hosts, cosmetic, model] = await Promise.all([
      get("data/hosts.json", {}),
      get("data/cosmetic.json", { generic: [], specific: {}, exceptions: {}, negated: {}, generichide: [] }),
      get("data/text_model.json", { bias: -20, threshold: 1.01, weights: {} }), // fallback never flags text
    ]);
    for (const k of ["ads", "adult", "malware", "phishing", "popup", "adultAds"]) hosts[k] ||= [];
    const sets = Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, new Set(v)]));
    const toSetMap = (o) => new Map(Object.entries(o).map(([k, v]) => [k, v]));
    return {
      sets,
      cosmetic: {
        generic: cosmetic.generic,
        specific: toSetMap(cosmetic.specific),
        exceptions: toSetMap(cosmetic.exceptions),
        negated: toSetMap(cosmetic.negated),
        generichide: new Set(cosmetic.generichide),
      },
      model: loadModel(model),
    };
  })();
  return dataPromise;
}

const DEFAULTS = { enabled: true, trusted: [], blocked: [] };
async function settings() {
  const s = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...s };
}

// ---------- settings -> DNR ----------
async function applySettings() {
  const s = await settings();
  await chrome.declarativeNetRequest.updateEnabledRulesets(
    s.enabled ? { enableRulesetIds: RULESETS } : { disableRulesetIds: RULESETS });
  const rules = [];
  const trusted = s.trusted.map(normalizeHost).filter(Boolean);
  const blocked = s.blocked.map(normalizeHost).filter(Boolean);
  if (trusted.length) rules.push({
    id: DYN.TRUST, priority: 20000, action: { type: "allowAllRequests" },
    condition: { requestDomains: trusted, resourceTypes: ["main_frame", "sub_frame"] },
  });
  if (s.enabled && blocked.length) {
    rules.push({
      id: DYN.USER_BLOCK_NAV, priority: 19000,
      action: { type: "redirect", redirect: { extensionPath: "/blocked.html?level=1&cat=user" } },
      condition: { requestDomains: blocked, resourceTypes: ["main_frame"] },
    });
    rules.push({
      id: DYN.USER_BLOCK_SUB, priority: 19000, action: { type: "block" },
      condition: { requestDomains: blocked, resourceTypes: ["sub_frame", "script", "image", "media", "xmlhttprequest", "object", "other"] },
    });
  }
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: Object.values(DYN), addRules: rules });
  cssCache.clear();
}

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(Object.keys(DEFAULTS));
  await chrome.storage.local.set({ ...DEFAULTS, ...cur });
  await applySettings();
});
chrome.runtime.onStartup.addListener(applySettings);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.enabled || changes.trusted || changes.blocked)) applySettings();
});

// ---------- per-frame status ----------
async function frameStatus(url) {
  const s = await settings();
  let host = "";
  try { host = normalizeHost(new URL(url).hostname); } catch { /* about:blank etc. */ }
  const trusted = !!host && s.trusted.some((t) => suffixes(host).includes(normalizeHost(t)));
  return { active: s.enabled && !trusted && /^https?:/.test(url), host };
}

// ---------- Level 3: element hiding CSS ----------
const cssCache = new Map();
async function cosmeticCss(host) {
  if (cssCache.has(host)) return cssCache.get(host);
  const { cosmetic } = await data();
  const chain = suffixes(host);
  const except = new Set();
  let generichide = false;
  const specific = [];
  for (const d of chain) {
    for (const s of cosmetic.exceptions.get(d) || []) except.add(s);
    for (const s of cosmetic.negated.get(d) || []) except.add(s);
    for (const s of cosmetic.specific.get(d) || []) specific.push(s);
    if (cosmetic.generichide.has(d)) generichide = true;
  }
  const selectors = (generichide ? specific : cosmetic.generic.concat(specific)).filter((s) => !except.has(s));
  let css = HELPER_CSS;
  for (let i = 0; i < selectors.length; i += 400) css += selectors.slice(i, i + 400).join(",") + "{display:none!important}";
  if (cssCache.size > 300) cssCache.delete(cssCache.keys().next().value);
  cssCache.set(host, css);
  return css;
}

// ---------- Level 3: which embedded hosts are bad ----------
async function classifyHosts(pageHost, hosts) {
  const { sets } = await data();
  const out = {};
  for (const h of hosts) {
    const host = normalizeHost(h);
    if (!host) continue;
    if (matchHost(sets.adult, host)) out[h] = "adult";
    else if (matchHost(sets.malware, host)) out[h] = "malware";
    else if (matchHost(sets.phishing, host)) out[h] = "phishing";
    else if (isThirdParty(host, pageHost) && matchHost(sets.ads, host)) out[h] = "ads";
  }
  return out;
}

// Level 2 signal: which of these hosts are adult-only ad networks?
async function adultAdNetworks(hosts) {
  const { sets } = await data();
  const set = new Set(sets.adultAds);
  return [...new Set(hosts.map(normalizeHost).filter((h) => h && matchHost(set, h)))];
}

// ---------- popups (new tabs opened by a page straight to a bad host) ----------
// Only tabs opened BY A WEB PAGE (onCreatedNavigationTarget from an http(s) source) are candidates.
//  * to an ad server or a bad host (adult / malware / phishing / user block list): closed;
//  * to a host on EasyList's popup list (these include normal sites that ad networks pop up): closed only when
//    the page's script called window.open() and the host is third-party to the opener — a link the user
//    clicks is never treated as a popup.
const openedBy = new Map(); // tabId -> { t, openerHost, openerTab }
const scriptOpens = new Map(); // opener tabId -> [{ t, url }] window.open() calls made by page script
// A new tab is a script popup only if its first URL is what a window.open() call in the opener asked for
// (or the call had no URL: about:blank popups that are navigated afterwards).
function isScripted(o) {
  const calls = scriptOpens.get(o.openerTab) || [];
  return calls.some((c) => Math.abs(c.t - o.t) < 3000 && (!c.url || c.url.startsWith("about:") || c.url === o.firstUrl));
}
chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
  let openerHost = "";
  try {
    const u = new URL(lastCommitted.get(d.sourceTabId) || "about:blank");
    if (/^https?:$/.test(u.protocol)) openerHost = u.hostname;
  } catch {}
  if (!openerHost) return; // opener is not a web page (new-tab page, about:blank, extension page)
  openedBy.set(d.tabId, { t: Date.now(), openerHost, openerTab: d.sourceTabId, firstUrl: d.url });
});
const lastCommitted = new Map(); // tabId -> committed main-frame URL
chrome.tabs.onRemoved.addListener((id) => { openedBy.delete(id); lastNav.delete(id); lastCommitted.delete(id); scriptOpens.delete(id); });

async function maybeKillPopup(tabId, url) {
  const o = openedBy.get(tabId);
  if (!o || Date.now() - o.t > 8000) return;
  const s = await settings();
  if (!s.enabled) return;
  let host;
  try { host = normalizeHost(new URL(url).hostname); } catch { return; }
  if (!host) return;
  const { sets } = await data();
  const userBlocked = new Set(s.blocked.map(normalizeHost));
  if (!isThirdParty(host, o.openerHost)) return;
  const scripted = isScripted(o);
  const adServer = matchHost(sets.ads, host);
  // user-opened tabs to bad hosts keep showing the block page; script popups to them are simply closed
  const badHost = matchHost(sets.adult, host) || matchHost(sets.malware, host) || matchHost(sets.phishing, host) || matchHost(userBlocked, host);
  const popupListed = matchHost(sets.popup, host);
  if (adServer || (scripted && (badHost || popupListed))) {
    openedBy.delete(tabId);
    chrome.tabs.remove(tabId).catch(() => {});
  }
}

// Remember the URL each tab tried to open so blocked.html can show it.
const lastNav = new Map();
chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId !== 0) return;
  if (!d.url.startsWith(chrome.runtime.getURL(""))) lastNav.set(d.tabId, d.url);
  maybeKillPopup(d.tabId, d.url);
  // the window.open() signal from the opener can arrive a moment after the navigation starts
  if (openedBy.has(d.tabId)) setTimeout(() => maybeKillPopup(d.tabId, d.url), 600);
});

// ---------- per-tab Level 3 / Level 2 counters ----------
async function bump(tabId, key, n = 1) {
  if (tabId === undefined || tabId < 0) return;
  const k = `stats:${tabId}`;
  const cur = (await chrome.storage.session.get(k))[k] || {};
  cur[key] = (cur[key] || 0) + n;
  await chrome.storage.session.set({ [k]: cur });
}
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  chrome.storage.session.remove(`stats:${d.tabId}`);
  if (/^https?:/.test(d.url)) lastCommitted.set(d.tabId, d.url);
  // A script popup that ended up (after server redirects) on our block page is closed.
  const o = openedBy.get(d.tabId);
  const scripted = o && isScripted(o);
  if (o && scripted && Date.now() - o.t < 8000 && d.url.startsWith(chrome.runtime.getURL("blocked.html"))) {
    openedBy.delete(d.tabId);
    chrome.tabs.remove(d.tabId).catch(() => {});
  } else {
    maybeKillPopup(d.tabId, d.url);
  }
});

// ---------- messages ----------
async function handle(msg, sender) {
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case "init": {
      const st = await frameStatus(msg.url);
      if (!st.active) return { active: false };
      const css = await cosmeticCss(st.host);
      if (tabId !== undefined) {
        await chrome.scripting.insertCSS({ target: { tabId, frameIds: [sender.frameId] }, css, origin: "USER" })
          .catch(() => {});
      }
      const { model } = await data();
      return { active: true, threshold: model.threshold };
    }
    case "checkHosts":
      return classifyHosts(msg.pageHost, msg.hosts.slice(0, 2000));
    case "classify": {
      const { model } = await data();
      return msg.texts.slice(0, 500).map((t) => score(model, t));
    }
    case "pageSignals": {
      const { model } = await data();
      const verdict = decidePage(msg.signals, model.threshold);
      if (verdict.block) {
        await bump(tabId, "l2_pages");
        const q = new URLSearchParams({ level: "2", cat: "adult", reason: verdict.reason, url: msg.url });
        verdict.redirect = chrome.runtime.getURL("blocked.html?" + q);
      }
      return verdict;
    }
    case "adultAdNetworks":
      return adultAdNetworks((msg.hosts || []).slice(0, 500));
    case "scriptOpen":
      if (tabId !== undefined) {
        const now = Date.now();
        const calls = (scriptOpens.get(tabId) || []).filter((c) => now - c.t < 10000);
        calls.push({ t: now, url: String(msg.url || "") });
        scriptOpens.set(tabId, calls);
      }
      return true;
    case "count":
      await bump(tabId, msg.key, msg.n);
      return true;
    case "blockedInfo":
      return { url: lastNav.get(tabId) || "" };
    case "getSettings":
      return settings();
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

// Warm the data so the first page does not wait on it.
data();
