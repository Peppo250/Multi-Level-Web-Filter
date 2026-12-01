// Multi-Level Web Filter — content script (all frames, document_start).
//
// Level 3 (element): asks the background worker to inject element-hiding CSS for this frame, hides embedded
//   media served by bad hosts, and blurs explicit text blocks (classified by the background worker).
// Level 2 (webpage, top frame only): reports page-level signals (self-declared adult rating, share of explicit
//   text, adult media) so the background can block the whole page.
(() => {
  if (window.__mlwfLoaded) return;
  window.__mlwfLoaded = true;
  if (!/^https?:$/.test(location.protocol)) return;

  const isTop = window === window.top;
  const MIN_TEXT = 60;
  const MAX_TEXT = 3000;

  const send = (msg) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; resolve(r); });
    } catch { resolve(null); } // extension reloaded / context invalidated
  });

  // window.open() called by page script (signalled by popup_hook.js in the page world)
  document.addEventListener("__mlwf_window_open", (e) => {
    send({ type: "scriptOpen", url: typeof e.detail === "string" ? e.detail : "" });
  }, true);

  let threshold = 0.9;
  const ready = send({ type: "init", url: location.href }).then((r) => {
    if (!r || !r.active) return false;
    threshold = r.threshold;
    return true;
  });

  // ---------------- Level 3: media from bad hosts ----------------
  const MEDIA_SEL = "iframe[src],frame[src],img[src],img[srcset],embed[src],object[data],video[src],video[poster],source[src],source[srcset],audio[src]";
  const seenMedia = new WeakSet();
  const page = { url: location.href, media: 0, adultMedia: 0, textChars: 0, explicitChars: 0, explicitBlocks: 0, reported: "" };

  function firstUrl(el) {
    const v = el.getAttribute("src") || el.getAttribute("data") || el.getAttribute("poster") || (el.getAttribute("srcset") || "").trim().split(/[\s,]+/)[0];
    try {
      const u = new URL(v, location.href);
      return /^https?:$/.test(u.protocol) ? u.hostname : null;
    } catch { return null; }
  }

  function mediaTarget(el) {
    if (el.tagName === "SOURCE") return el.closest("video,audio,picture") || el;
    return el;
  }

  async function scanMedia(root) {
    const els = [];
    const hosts = new Set();
    const list = root.querySelectorAll ? root.querySelectorAll(MEDIA_SEL) : [];
    for (const el of list) {
      if (seenMedia.has(el)) continue;
      seenMedia.add(el);
      const h = firstUrl(el);
      if (!h) continue;
      els.push([el, h]);
      hosts.add(h);
    }
    if (!els.length) return;
    const bad = (await send({ type: "checkHosts", pageHost: location.hostname, hosts: [...hosts] })) || {};
    let hidden = 0;
    for (const [el, h] of els) {
      const visual = el.tagName !== "SOURCE" || el.parentElement?.tagName !== "AUDIO";
      if (visual) page.media++;
      const cat = bad[h];
      if (!cat) continue;
      if (cat === "adult") page.adultMedia++;
      const target = mediaTarget(el);
      if (!target.hasAttribute("data-mlwf-hide")) {
        target.setAttribute("data-mlwf-hide", cat);
        hidden++;
      }
    }
    if (hidden) send({ type: "count", key: "l3_media", n: hidden });
  }

  // ---------------- Level 3: explicit text ----------------
  const BLOCK_TAGS = new Set(["P", "LI", "BLOCKQUOTE", "DD", "DT", "TD", "TH", "PRE", "DIV", "ARTICLE", "SECTION", "ASIDE", "MAIN",
    "BODY", "H1", "H2", "H3", "H4", "H5", "H6", "FIGCAPTION", "CAPTION", "LEGEND", "FORM", "UL", "OL", "DL", "TABLE", "TR",
    "HEADER", "FOOTER", "NAV", "DETAILS", "SUMMARY", "ADDRESS", "CENTER", "FIELDSET"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "TEMPLATE", "CODE"]);
  const classified = new WeakMap(); // block element -> text it was classified with

  function blockOf(node) {
    let b = node.parentElement;
    while (b && !BLOCK_TAGS.has(b.tagName)) b = b.parentElement;
    return b;
  }

  function collectBlocks(root) {
    const map = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const v = n.nodeValue;
        if (!v || v.length < 2 || !/\S/.test(v)) return NodeFilter.FILTER_REJECT;
        const p = n.parentElement;
        if (!p || SKIP_TAGS.has(p.tagName) || p.isContentEditable) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      const b = blockOf(n);
      if (!b || b.closest("[data-mlwf-hide],[data-mlwf-blur]")) continue;
      map.set(b, (map.get(b) || "") + " " + n.nodeValue);
    }
    const out = [];
    for (const [el, raw] of map) {
      const text = raw.replace(/\s+/g, " ").trim();
      if (text.length < MIN_TEXT) continue;
      if (classified.get(el) === text) continue;
      out.push([el, text.slice(0, MAX_TEXT)]);
    }
    return out;
  }

  async function scanText(root) {
    const blocks = collectBlocks(root);
    if (!blocks.length) return;
    let blurred = 0;
    for (let i = 0; i < blocks.length; i += 300) {
      const chunk = blocks.slice(i, i + 300);
      const scores = await send({ type: "classify", texts: chunk.map(([, t]) => t) });
      if (!Array.isArray(scores)) return;
      chunk.forEach(([el, text], j) => {
        const prev = classified.get(el);
        classified.set(el, text);
        if (prev === undefined) page.textChars += text.length;
        if (scores[j] >= threshold) {
          if (prev === undefined) { page.explicitChars += text.length; page.explicitBlocks++; }
          if (el.tagName !== "BODY" && !el.hasAttribute("data-mlwf-blur")) {
            el.setAttribute("data-mlwf-blur", "explicit");
            el.setAttribute("title", "Hidden by Multi-Level Web Filter (explicit text)");
            blurred++;
          }
        }
      });
    }
    if (blurred) send({ type: "count", key: "l3_text", n: blurred });
  }

  // Platforms that label individual posts as NSFW: hide those posts (element level).
  const NSFW_POST_SEL = "shreddit-post[nsfw], shreddit-post[is-nsfw], [data-testid='post-container'][data-nsfw='true'], article[data-nsfw='true']";
  function hideLabelledPosts(root) {
    if (!root.querySelectorAll) return;
    let n = 0;
    for (const el of root.querySelectorAll(NSFW_POST_SEL)) {
      if (!el.hasAttribute("data-mlwf-hide")) { el.setAttribute("data-mlwf-hide", "nsfw-post"); n++; }
    }
    if (n) send({ type: "count", key: "l3_posts", n });
  }

  // ---------------- Level 2: page signals (top frame) ----------------
  const ADULT_AD_VERIFY = /^(exoclick|juicyads|trafficjunky|ero-advertising|tsyndicate|clickadilla|adspyglass|trafficstars)/;
  function declaredAdult() {
    for (const m of document.querySelectorAll("meta")) {
      const name = (m.getAttribute("name") || m.getAttribute("property") || m.getAttribute("http-equiv") || "").toLowerCase().trim();
      const c = (m.getAttribute("content") || "").toLowerCase();
      if (!name) continue;
      if (c.includes("rta-5042-1996-1400-1577-rta")) return "RTA adult label";
      if ((name === "rating" || name === "pics-label") && /\b(adult|mature|restricted|explicit|18\+)\b/.test(c)) return `meta ${name}="${c.slice(0, 30)}"`;
      if (name === "og:restrictions:age" && /\b(18|21)\+?/.test(c)) return "og:restrictions:age 18+";
      if (ADULT_AD_VERIFY.test(name)) return `adult ad-network verification tag (${name})`;
    }
    if (/(^|\.)reddit\.com$/.test(location.hostname)) {
      if (document.querySelector("shreddit-subreddit-header[nsfw], shreddit-subreddit-header[over18], shreddit-async-loader[bundlename='nsfw_blocking_modal'], xpromo-nsfw-blocking-container")) return "reddit NSFW community";
      if (/\/comments\//.test(location.pathname) && document.querySelector("shreddit-post[nsfw]")) return "reddit NSFW post";
    }
    return null;
  }

  async function headScore() {
    const desc = document.querySelector("meta[name='description' i],meta[property='og:description']")?.getAttribute("content") || "";
    const text = `${document.title} ${desc}`.trim();
    if (text.length < 20) return 0;
    const s = await send({ type: "classify", texts: [text] });
    return Array.isArray(s) ? s[0] : 0;
  }

  // Short link texts (video / gallery titles) are too short to classify one by one; scored together they show
  // what a listing page is about. Used only to corroborate an explicit page title/description.
  async function linkTextScore() {
    const seen = new Set();
    for (const a of document.querySelectorAll("a[href]")) {
      const t = (a.getAttribute("title") || a.textContent || "").replace(/\s+/g, " ").trim();
      if (t.length >= 12 && t.length <= 160) seen.add(t);
      if (seen.size >= 120) break;
    }
    const text = [...seen].join(". ");
    if (text.length < 300) return 0;
    const s = await send({ type: "classify", texts: [text.slice(0, MAX_TEXT)] });
    return Array.isArray(s) ? s[0] : 0;
  }

  // Adult-site vocabulary of titles and listings (not prose). "pornography" is deliberately excluded so pages
  // ABOUT the topic (encyclopedia, research, news) never match.
  const ADULT_LISTING = /\b(porn|porno|pornos|xxx|sex ?videos?|sex ?tube|sex ?clips?|nudes?|hentai|milfs?|blowjobs?|creampie|camgirls?|cam ?girls|blue ?films?|bokep|jav ?(hd|uncensored)?|nsfw|xvideos?|onlyfans ?leaks?)\b/i;
  function lexicalListing() {
    const desc = document.querySelector("meta[name='description' i],meta[property='og:description']")?.getAttribute("content") || "";
    const head = ADULT_LISTING.test(document.title) || ADULT_LISTING.test(desc);
    const titles = new Set();
    for (const a of document.querySelectorAll("a[href]")) {
      const t = (a.getAttribute("title") || a.textContent || "").replace(/\s+/g, " ").trim();
      if (t.length >= 12 && t.length <= 160) titles.add(t);
      if (titles.size >= 200) break;
    }
    const arr = [...titles];
    const share = arr.length >= 15 ? arr.filter((t) => ADULT_LISTING.test(t)).length / arr.length : 0;
    return { head, share: Math.round(share * 100) / 100, links: arr.length };
  }

  // Hosts referenced by scripts, frames, resource hints and meta tags: an adult-only ad network among them
  // marks the page as adult, whatever its language.
  async function adultAdNetwork() {
    const hosts = new Set();
    const add = (u) => { try { const x = new URL(u, location.href); if (/^https?:$/.test(x.protocol)) hosts.add(x.hostname); } catch {} };
    for (const el of document.querySelectorAll("script[src], iframe[src], link[href]")) add(el.getAttribute("src") || el.getAttribute("href"));
    for (const m of document.querySelectorAll("meta[content]")) for (const u of (m.getAttribute("content").match(/https?:\/\/[^\s,;"']+/g) || [])) add(u);
    for (const s of document.querySelectorAll("script:not([src])")) {
      for (const u of ((s.textContent || "").slice(0, 20000).match(/\/\/[a-z0-9.-]+\.[a-z]{2,}\//gi) || []).slice(0, 50)) add("https:" + u);
    }
    if (!hosts.size) return null;
    const hits = await send({ type: "adultAdNetworks", hosts: [...hosts] });
    return Array.isArray(hits) && hits.length ? hits[0] : null;
  }

  async function reportPage() {
    if (!isTop) return;
    const signals = {
      declaredAdult: declaredAdult(),
      media: page.media, adultMedia: page.adultMedia,
      textChars: page.textChars, explicitChars: page.explicitChars, explicitBlocks: page.explicitBlocks,
      headScore: await headScore(),
    };
    signals.linkScore = signals.headScore >= threshold ? await linkTextScore() : 0;
    const lex = lexicalListing();
    signals.adultTitle = lex.head;
    signals.adultLinkShare = lex.share;
    signals.adultAdNetwork = await adultAdNetwork();
    const key = JSON.stringify(signals);
    if (key === page.reported) return;
    page.reported = key;
    const verdict = await send({ type: "pageSignals", url: location.href, signals });
    // replace() so "Back" on the block page skips the bad page instead of bouncing into it again
    if (verdict && verdict.block && verdict.redirect) location.replace(verdict.redirect);
  }

  // ---------------- driver ----------------
  let running = false, again = false;
  async function scan() {
    if (running) { again = true; return; }
    running = true;
    try {
      if (location.href !== page.url) { // SPA navigation: start a fresh page assessment
        Object.assign(page, { url: location.href, media: 0, adultMedia: 0, textChars: 0, explicitChars: 0, explicitBlocks: 0, reported: "" });
      }
      const root = document.documentElement;
      hideLabelledPosts(root);
      await Promise.all([scanMedia(root), scanText(document.body || root)]);
      await reportPage();
    } catch (e) {
      // never break the page
    } finally {
      running = false;
      if (again) { again = false; setTimeout(scan, 300); }
    }
  }

  let timer = null;
  function schedule(delay = 400) {
    if (timer) return;
    timer = setTimeout(() => { timer = null; scan(); }, delay);
  }

  ready.then((active) => {
    if (!active) return;
    window.__mlwfActive = true;
    const start = () => {
      scan();
      new MutationObserver(() => schedule()).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["src", "srcset", "data", "nsfw"] });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
    else start();
    window.addEventListener("load", () => schedule(50), { once: true });
  });
})();
