// Unit / integrity tests (no browser).   node tests/unit.mjs
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { loadModel, score } from "../extension/lib/textmodel.js";
import { suffixes, matchHost, siteOf, isThirdParty, normalizeHost } from "../extension/lib/hosts.js";
import { decidePage } from "../extension/lib/policy.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
let passed = 0, failed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  ", name); } catch (e) { failed++; console.log("  FAIL", name, "\n       ", e.message.split("\n")[0]); } };

// ---- text model: JS port must match the Python scorer used for evaluation ----
const modelJson = json("extension/data/text_model.json");
const model = loadModel(modelJson);
test("text model: JS scores match Python scores on 300 held-out texts (|diff| < 1e-9)", () => {
  const parity = json("tests/fixtures/parity.json");
  assert.ok(parity.length >= 100);
  for (const { t, s } of parity) {
    const text = Buffer.from(t, "base64").toString("utf8");
    assert.ok(Math.abs(score(model, text) - s) < 1e-9, `mismatch for: ${text.slice(0, 60)}`);
  }
});
test("text model: prototype keys are not features (constructor, __proto__, toString)", () => {
  assert.ok(Number.isFinite(score(model, "constructor __proto__ toString hasOwnProperty valueOf")));
});
test("text model: threshold is set and strict", () => assert.ok(modelJson.threshold >= 0.5 && modelJson.threshold < 1));

// ---- host helpers ----
test("suffixes", () => assert.deepEqual(suffixes("a.b.example.co.uk"), ["a.b.example.co.uk", "b.example.co.uk", "example.co.uk", "co.uk"]));
test("normalizeHost strips www and trailing dot", () => assert.equal(normalizeHost("WWW.Example.com."), "example.com"));
test("matchHost matches subdomains, not look-alikes", () => {
  const s = new Set(["doubleclick.net"]);
  assert.equal(matchHost(s, "ad.doubleclick.net"), "doubleclick.net");
  assert.equal(matchHost(s, "notdoubleclick.net"), null);
  assert.equal(matchHost(s, "doubleclick.net.evil.com"), null);
});
test("siteOf / isThirdParty", () => {
  assert.equal(siteOf("news.bbc.co.uk"), "bbc.co.uk");
  assert.equal(siteOf("a.b.github.io"), "github.io");
  assert.equal(isThirdParty("cdn.example.com", "www.example.com"), false);
  assert.equal(isThirdParty("ads.tracker.com", "www.example.com"), true);
});

// ---- Level 2 page policy ----
const T = modelJson.threshold;
test("policy: self-declared adult page is blocked", () => assert.ok(decidePage({ declaredAdult: "RTA adult label" }, T).block));
test("policy: one explicit comment on a long page does NOT block the page", () =>
  assert.ok(!decidePage({ explicitBlocks: 1, explicitChars: 400, textChars: 6000, media: 10, adultMedia: 0, headScore: 0 }, T).block));
test("policy: mostly explicit page is blocked", () =>
  assert.ok(decidePage({ explicitBlocks: 5, explicitChars: 3000, textChars: 4000, media: 0, adultMedia: 0, headScore: 0 }, T).block));
test("policy: gallery of adult embeds is blocked", () =>
  assert.ok(decidePage({ explicitBlocks: 0, explicitChars: 0, textChars: 100, media: 6, adultMedia: 6, headScore: 0 }, T).block));
test("policy: one adult image among many on a news page does NOT block", () =>
  assert.ok(!decidePage({ explicitBlocks: 0, explicitChars: 0, textChars: 5000, media: 40, adultMedia: 1, headScore: 0 }, T).block));
test("policy: explicit title + explicit listing titles blocks (tube-style page)", () =>
  assert.ok(decidePage({ explicitBlocks: 0, explicitChars: 0, textChars: 200, media: 30, adultMedia: 0, headScore: 0.99, linkScore: 0.95 }, T).block));
test("policy: explicit listing titles without an explicit page title do NOT block", () =>
  assert.ok(!decidePage({ explicitBlocks: 0, explicitChars: 0, textChars: 200, media: 30, adultMedia: 0, headScore: 0.1, linkScore: 0.99 }, T).block));
test("policy: adult title + mostly adult link titles blocks (tube listing)", () =>
  assert.ok(decidePage({ explicitBlocks: 0, textChars: 100, media: 40, adultMedia: 0, headScore: 0, adultTitle: true, adultLinkShare: 0.6 }, T).block));
test("policy: adult word in title but normal links does NOT block (news / research page)", () =>
  assert.ok(!decidePage({ explicitBlocks: 0, textChars: 5000, media: 10, adultMedia: 0, headScore: 0, adultTitle: true, adultLinkShare: 0.05 }, T).block));
test("policy: page embedding an adult-only ad network is blocked (language independent)", () =>
  assert.ok(decidePage({ explicitBlocks: 0, textChars: 2000, media: 10, adultMedia: 0, headScore: 0, adultAdNetwork: "juicyads.com" }, T).block));
test("data: adult-only ad networks compiled, and none of them is a mainstream ad network", () => {
  const aa = new Set(json("extension/data/hosts.json").adultAds);
  assert.ok(aa.size > 50, `only ${aa.size}`);
  for (const h of ["doubleclick.net", "googlesyndication.com", "amazon-adsystem.com", "taboola.com", "outbrain.com", "criteo.com", "adnxs.com"]) assert.ok(!matchHost(aa, h), h);
});
test("policy: explicit title alone (no explicit content) does NOT block", () =>
  assert.ok(!decidePage({ explicitBlocks: 0, explicitChars: 0, textChars: 3000, media: 5, adultMedia: 0, headScore: 0.99 }, T).block));

// ---- compiled rules integrity ----
const l1 = json("extension/rules/l1_sites.json"), l2 = json("extension/rules/l2_urls.json");
test("DNR: rule ids unique per ruleset", () => {
  for (const rs of [l1, l2]) assert.equal(new Set(rs.map((r) => r.id)).size, rs.length);
});
test("DNR: total static rules within Chrome's guaranteed 30,000", () => assert.ok(l1.length + l2.length <= 30000, `${l1.length + l2.length}`));
test("DNR: regex rules within Chrome's 1,000 limit", () => assert.ok([...l1, ...l2].filter((r) => r.condition.regexFilter).length <= 1000));
test("DNR: no rule blocks main_frame navigation except the adult/malware/phishing category redirects", () => {
  for (const r of [...l1, ...l2]) {
    if (r.action.type === "block" && (r.condition.resourceTypes || []).includes("main_frame")) {
      assert.fail(`rule ${r.id} blocks main_frame: ${JSON.stringify(r.condition).slice(0, 120)}`);
    }
  }
});

// Essential services a page needs: must never be on a block list, whatever the upstream lists say.
const NEVER_BLOCK = ["google.com", "www.google.com", "youtube.com", "www.youtube.com", "i.ytimg.com", "wikipedia.org", "en.wikipedia.org",
  "upload.wikimedia.org", "github.com", "githubusercontent.com", "stackoverflow.com", "cdn.jsdelivr.net", "cdnjs.cloudflare.com", "unpkg.com",
  "fonts.googleapis.com", "fonts.gstatic.com", "ajax.googleapis.com", "code.jquery.com", "js.stripe.com", "www.paypal.com",
  "challenges.cloudflare.com", "www.recaptcha.net", "www.gstatic.com", "maps.googleapis.com", "player.vimeo.com", "b-cdn.net",
  "cloudfront.net", "amazonaws.com", "akamaihd.net", "fastly.net", "cdn.shopify.com", "pbs.twimg.com", "apple.com", "microsoft.com",
  "login.microsoftonline.com", "accounts.google.com", "bbc.com", "bbc.co.uk", "nytimes.com", "reddit.com", "amazon.com", "netflix.com",
  "yandex.by", "kinopoisk.ru", "ekstrabladet.dk", "sussex.ac.uk", "essex.ac.uk", "adultswim.com", "dickssportinggoods.com", "tripod.com", "perfdrive.com"];
const hosts = json("extension/data/hosts.json");
for (const cat of ["adult", "malware", "phishing", "ads"]) {
  const set = new Set(hosts[cat]);
  test(`never-block list: no essential host is in the ${cat} set`, () => {
    const bad = NEVER_BLOCK.filter((h) => matchHost(set, h));
    assert.deepEqual(bad, []);
  });
}
test("cosmetic: no selector so broad it hides normal layout (header, nav, main, article, footer, .header, .content, .banner)", () => {
  const cos = json("extension/data/cosmetic.json");
  const broad = new Set(["header", "nav", "main", "article", "footer", "aside", "section", "div", ".header", ".content", ".banner", "#header", "#content", ".container", ".main", "body", "html", "img", "iframe", "p"]);
  assert.deepEqual(cos.generic.filter((s) => broad.has(s)), []);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
