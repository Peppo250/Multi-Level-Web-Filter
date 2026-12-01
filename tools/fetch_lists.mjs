// Downloads the upstream source lists used to compile the extension's rules.
// Usage: node tools/fetch_lists.mjs   (writes into build/lists/)
import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "build", "lists");

export const SOURCES = {
  // Ads + trackers (network rules, element hiding rules)
  "easylist.txt": "https://easylist.to/easylist/easylist.txt",
  "easyprivacy.txt": "https://easylist.to/easylist/easyprivacy.txt",
  // Adult websites
  "porn_hosts.txt": "https://raw.githubusercontent.com/StevenBlack/hosts/master/extensions/porn/sinfonietta/hosts",
  "porn_clef.txt": "https://raw.githubusercontent.com/StevenBlack/hosts/master/extensions/porn/clefspeare13/hosts",
  // Malware + phishing websites (derived from URLhaus / PhishTank / OpenPhish, popular domains already removed upstream)
  "malware_hosts.txt": "https://curbengh.github.io/malware-filter/urlhaus-filter-hosts.txt",
  "phishing_hosts.txt": "https://curbengh.github.io/phishing-filter/phishing-filter-hosts.txt",
  // Extra ad / tracker / telemetry coverage (third-party requests only)
  "ubo_privacy.txt": "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt",
  "adguard_dns.txt": "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
  // Second adult list: only domains ALSO having an explicit name are added (tools/oracle_candidates.mjs)
  "oracle_porn.txt": "https://blocklistproject.github.io/Lists/alt-version/porn-nl.txt",
  // Independent ad-server list. NOT compiled into the extension: used only as an evaluation oracle.
  "pgl.txt": "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=nohtml&showintro=0&mimetype=plaintext",
};

async function main() {
  await mkdir(OUT, { recursive: true });
  for (const [name, url] of Object.entries(SOURCES)) {
    process.stdout.write(`fetching ${name} ... `);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    const text = await res.text();
    await writeFile(join(OUT, name), text);
    console.log(`${text.length} bytes`);
  }
  console.log("Also needed: Tranco top sites (false-positive review + popularity filter). Download https://tranco-list.eu/top-1m.csv.zip and unzip top-1m.csv to build/lists/tranco.csv");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
