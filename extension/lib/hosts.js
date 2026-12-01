// Hostname helpers shared by the background worker and the tests.

export function normalizeHost(h) {
  return String(h || "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}

// "a.b.example.co.uk" -> ["a.b.example.co.uk", "b.example.co.uk", "example.co.uk", "co.uk"]
export function suffixes(host) {
  const parts = normalizeHost(host).split(".");
  const out = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join("."));
  return out;
}

// Returns the listed entry (host or parent domain) that matches, or null.
export function matchHost(set, host) {
  for (const s of suffixes(host)) if (set.has(s)) return s;
  return null;
}

// Approximate registrable domain ("site"). Good enough to tell first- from third-party.
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "ne", "or", "go", "gob", "mil", "nic", "ltd", "plc", "sch"]);
export function siteOf(host) {
  const p = normalizeHost(host).split(".");
  if (p.length <= 2) return p.join(".");
  const sld = p[p.length - 2], tld = p[p.length - 1];
  if (tld.length === 2 && SECOND_LEVEL.has(sld)) return p.slice(-3).join(".");
  return p.slice(-2).join(".");
}

export function isThirdParty(requestHost, pageHost) {
  return siteOf(requestHost) !== siteOf(pageHost);
}
