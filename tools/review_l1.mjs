// Lists popular domains (Tranco top N) that the L1 host sets would block, for manual false-positive review.
import { readFileSync } from "node:fs";
const N = +process.argv[2] || 10000;
const hosts = JSON.parse(readFileSync("extension/data/hosts.json", "utf8"));
const top = readFileSync("build/lists/tranco.csv", "utf8").split(/\r?\n/).slice(0, N).map(l => l.split(",")[1]).filter(Boolean);
const sets = Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, new Set(v)]));
const hit = (set, d) => { const p = d.split("."); for (let i = 0; i < p.length - 1; i++) if (set.has(p.slice(i).join("."))) return p.slice(i).join("."); return null; };
for (const cat of ["adult", "malware", "phishing", "ads"]) {
  const rows = [];
  top.forEach((d, i) => { const h = hit(sets[cat], d); if (h) rows.push(`${i + 1}\t${d}${h !== d ? " (via " + h + ")" : ""}`); });
  console.log(`== ${cat}: ${rows.length} of top ${N}`); console.log(rows.join("\n"));
}
