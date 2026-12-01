import { normalizeHost } from "./lib/hosts.js";

const $ = (id) => document.getElementById(id);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
let host = "";
try { const u = new URL(tab.url); if (/^https?:$/.test(u.protocol)) host = normalizeHost(u.hostname); } catch {}
$("site").textContent = host || "(no website)";

async function render() {
  const s = await chrome.storage.local.get({ enabled: true, trusted: [], blocked: [] });
  $("enabled").checked = s.enabled;
  $("trust").textContent = s.trusted.includes(host) ? "Stop trusting" : "Trust this site";
  $("block").textContent = s.blocked.includes(host) ? "Unblock" : "Block this site";
  $("trust").disabled = $("block").disabled = !host;
  for (const [key, ul] of [["trusted", $("trustedList")], ["blocked", $("blockedList")]]) {
    ul.replaceChildren(...s[key].map((h) => {
      const li = document.createElement("li");
      li.textContent = h;
      const b = document.createElement("button");
      b.textContent = "×"; b.title = "Remove";
      b.onclick = () => toggle(key, h, false);
      li.append(b);
      return li;
    }));
  }
}

async function toggle(key, h, on) {
  const s = await chrome.storage.local.get({ [key]: [] });
  const set = new Set(s[key]);
  (on ?? !set.has(h)) ? set.add(h) : set.delete(h);
  await chrome.storage.local.set({ [key]: [...set].sort() });
  render();
}

async function stats() {
  if (tab?.id === undefined) return;
  const k = `stats:${tab.id}`;
  const st = (await chrome.storage.session.get(k))[k] || {};
  $("l3").textContent = (st.l3_media || 0) + (st.l3_text || 0) + (st.l3_posts || 0);
  try {
    const { rulesMatchedInfo } = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
    $("l1").textContent = rulesMatchedInfo.filter((r) => r.rule.rulesetId === "l1_sites" || r.rule.rulesetId === "_dynamic").length;
    $("l2").textContent = rulesMatchedInfo.filter((r) => r.rule.rulesetId === "l2_urls").length + (st.l2_pages || 0);
  } catch { /* rate limited */ }
}

$("enabled").onchange = (e) => chrome.storage.local.set({ enabled: e.target.checked });
$("trust").onclick = async () => { await toggle("trusted", host); chrome.tabs.reload(tab.id); };
$("block").onclick = async () => { await toggle("blocked", host); chrome.tabs.reload(tab.id); };
render();
stats();
