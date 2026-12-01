// Finds popular adult domains our compiled lists miss, using TWO independent signals so precision stays high:
//   1) the domain is on a second, independent adult list (blocklistproject porn list), and
//   2) the domain name itself carries an unambiguous adult token.
// Either signal alone has false positives (the second list includes dating apps and AI chat sites; names like
// "sussex" contain "sex"), so neither is used alone.
//   node tools/oracle_candidates.mjs [topN]   -> prints candidates; build.mjs reads build/lists/oracle_porn.txt the same way
import { readFileSync } from "node:fs";

export const ADULT_NAME_TOKEN = /((?<![a-z])anal(?![a-z])|anal(?=porn|sex|tube|galore|xxx|fuck)|(?<![a-z])xvideo|porn|xxx|xnxx|xhamster|hentai|fuck|pussy|milf|bokep|sexo|sexy|sex(?!ton|tant|tet|agesim|ism)|nude|naked|nsfw|camgirl|escort|erotic|eroti[ck]|fap|jav(hd|porn|xxx|tube|bus|guru|lib|db|most|tiful|free|sub|hub|bangers)|tube8|redtube|youporn|spankbang|onlyfan|chaturbate|stripchat|bongacam|livejasmin|cam4|cams?(soda|rips)|lesbian|shemale|tranny|gay(porn|tube|sex)|incest|hardcore|blowjob|boob|tits|horny|slut|whore|kahani|chudai|desisex|bhabhi|nangi|phimsex|seks|sikis|porno|pornhub|brazzers|bangbros|xvv|kink|fetish|bdsm|hotwife|swinger|69)/i;

export function oracleAdditions(oracleText, ours, topDomains) {
  const oracle = new Set(oracleText.split(/\r?\n/).map((l) => l.trim().toLowerCase().replace(/^www\./, "")).filter((l) => l && !l.startsWith("#")));
  const listed = (set, d) => { const p = d.split("."); for (let i = 0; i < p.length - 1; i++) if (set.has(p.slice(i).join("."))) return true; return false; };
  const out = [];
  for (const d of topDomains) {
    if (!oracle.has(d) || listed(ours, d)) continue;
    const name = d.split(".").slice(0, -1).join(".");
    if (ADULT_NAME_TOKEN.test(name)) out.push(d);
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith("oracle_candidates.mjs")) {
  const N = +process.argv[2] || 100000;
  const hosts = JSON.parse(readFileSync("extension/data/hosts.json", "utf8"));
  const top = readFileSync("build/lists/tranco.csv", "utf8").split(/\r?\n/).slice(0, N).map((l) => l.split(",")[1]).filter(Boolean);
  const add = oracleAdditions(readFileSync("build/lists/oracle_porn.txt", "utf8"), new Set(hosts.adult), top);
  console.log(add.length, "candidates");
  console.log(add.join("\n"));
}
