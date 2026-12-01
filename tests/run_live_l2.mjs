// Live check of the page-level adult detector on sites that are NOT on any compiled list.
// Candidates: popular domains (Tranco top 100k) that the second adult list (blocklistproject) contains but our
// build does not block. That list is noisy (it includes dating apps etc.), so every page title is recorded
// and the ground truth is assigned by reviewing the titles (see test-results/live/live_l2_report.json).
//
//   node tests/run_live_l2.mjs [count]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, settle } from "./lib/browser.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "test-results", "live");
mkdirSync(OUT, { recursive: true });
const N = +process.argv[2] || 25;
const hosts = JSON.parse(readFileSync(join(ROOT, "extension", "data", "hosts.json"), "utf8"));
const ours = new Set([...hosts.adult, ...hosts.ads, ...hosts.malware, ...hosts.phishing]);
const listed = (d) => { const p = d.split("."); for (let i = 0; i < p.length - 1; i++) if (ours.has(p.slice(i).join("."))) return true; return false; };
const oracle = new Set(readFileSync(join(ROOT, "build", "lists", "oracle_porn.txt"), "utf8").split(/\r?\n/).map((l) => l.trim().replace(/^www\./, "")).filter((l) => l && !l.startsWith("#")));
const top = readFileSync(join(ROOT, "build", "lists", "tranco.csv"), "utf8").split(/\r?\n/).slice(0, 100000).map((l) => l.split(",")[1]).filter(Boolean);
const candidates = top.filter((d) => oracle.has(d) && !listed(d)).slice(0, N);

const base = await launch({ withExtension: false });
const ext = await launch({ withExtension: true });
const rows = [];
for (const d of candidates) {
  const url = `https://${d}/`;
  const bp = await base.context.newPage();
  let title = "", reachable = true;
  try { await bp.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }); await settle(bp, 1500); title = (await bp.title()).slice(0, 90); } catch { reachable = false; }
  const signals = reachable ? await bp.evaluate(() => [...document.querySelectorAll("meta")].map((m) => `${m.getAttribute("name") || m.getAttribute("property") || ""}=${(m.getAttribute("content") || "").slice(0, 40)}`).filter((s) => /rating|rta|restrictions|exoclick|juicyads|trafficjunky/i.test(s))).catch(() => []) : [];
  await bp.close();
  const ep = await ext.context.newPage();
  try { await ep.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }); } catch {}
  try { await settle(ep, 3000); } catch {}
  const blocked = ep.url().includes("/blocked.html");
  const extLoaded = blocked || /^https?:/.test(ep.url());
  const reason = blocked ? decodeURIComponent((ep.url().match(/reason=([^&]*)/) || [, ""])[1]).replace(/\+/g, " ") : "";
  await ep.close();
  // scored only when the page loaded in BOTH runs (ISP blocks / bot walls / certificate interception excluded)
  const scorable = reachable && extLoaded && !/just a moment|attention required|access restricted|access denied/i.test(title);
  rows.push({ domain: d, reachable, extLoaded, scorable, title, adultSignals: signals, blocked, reason });
  console.log(`${blocked ? "BLOCKED" : "allowed"}  ${d}  | ${scorable ? title : "(not scorable: unreachable / bot wall)"} ${signals.length ? "| " + signals.join(" ") : ""}${reason ? " | " + reason : ""}`);
}
await base.close();
await ext.close();
writeFileSync(join(OUT, "live_l2_report.json"), JSON.stringify(rows, null, 2));
