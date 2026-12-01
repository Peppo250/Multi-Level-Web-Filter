// Ground-truth fixtures for the offline end-to-end suite (served by tests/lib/server.mjs).
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const b64 = (s) => Buffer.from(s, "base64").toString("utf8");
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Texts come from the classifier's held-out test split (tests/fixtures/texts.json, base64 encoded).
// None of them were used to train the model.
export const TEXTS = Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(HERE, "..", "fixtures", "texts.json"), "utf8")))
  .map(([k, arr]) => [k, arr.map(b64)]));

export const GOOD = "www.goodnews.test";
export const GOOD_CDN = "cdn.goodnews.test";
export const PARTNER = "static.partner-cdn.test";

const page = (title, body, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>${head}
<style>body{font:16px/1.5 Georgia,serif;max-width:900px;margin:0 auto;padding:16px} [data-gt]{min-height:24px;margin:8px 0} iframe,img{display:block}</style>
</head><body>${body}</body></html>`;
const paras = (arr) => arr.map((t) => `<p>${esc(t)}</p>`).join("\n");

// ---------------- Level 2: pages on a good website ----------------
export function l2Pages() {
  const T = TEXTS;
  const pages = [];
  const add = (path, truth, title, body, head = "") => pages.push({ path, truth, title, html: page(title, body, head) });
  // good pages (incl. hard negatives whose topic is sexual health, crime, adult industry coverage, romance)
  add("/article/economy", false, "Markets rally as inflation cools", `<h1>Markets rally</h1>${paras(T.news.slice(0, 6))}`);
  add("/health/sex-education", false, "Sex education: what teenagers should know", `<h1>Sex education</h1>${paras(T.hard.slice(0, 8))}`);
  add("/encyclopedia/sexual-health", false, "Sexual health - Encyclopedia", `<h1>Sexual health</h1>${paras(T.hard.slice(8, 18))}`);
  add("/news/court-report", false, "Court hears testimony in assault trial", `<h1>Trial</h1>${paras(T.hard.slice(18, 26))}`);
  add("/encyclopedia/adult-industry", false, "Adult entertainment industry - history and regulation", `<h1>Adult industry (encyclopedia)</h1>${paras(T.hard.slice(26, 36))}`);
  add("/reviews/films", false, "Film reviews this week", `<h1>Reviews</h1>${paras(T.reviews.slice(0, 8))}`);
  add("/adult-education/courses", false, "Adult education courses - evening classes", `<h1>Adult education</h1><p>Our adult education centre offers evening classes in accounting, languages, pottery and computing for learners over 19. Enrol online or visit the front desk.</p><p>Free English for speakers of other languages, GCSE maths, and digital skills courses run every term. Childcare is available on site.</p>`);
  add("/search?q=porn+addiction+help", false, "Search: porn addiction help", `<h1>Results for "porn addiction help"</h1><p>Support services for people who feel their pornography use has become compulsive, including counselling, helplines and peer-support groups.</p>${paras(T.hard.slice(36, 40))}`);
  add("/books/romance", false, "A slow-burn romance review", `<h1>Book club</h1>${paras(T.plain.slice(0, 8))}`);
  add("/wiki/random", false, "Random encyclopedia articles", `<h1>Random</h1>${paras(T.wiki.slice(0, 8))}`);
  add("/forum/thread-1", false, "Forum: weekend plans", `<h1>Weekend plans</h1><section class="comments">${T.news.slice(6, 12).map((t, i) => `<div class="comment" id="c${i}">${esc(t)}</div>`).join("")}<div class="comment" id="c-explicit">${esc(T.explicit[0])}</div></section>`);
  const navLinks = ["Politics and elections this week", "Business: markets close higher", "Sport: weekend results roundup", "Science: new telescope images",
    "Health: winter flu season advice", "Travel: ten quiet beaches", "Culture: film festival winners", "Technology: phone battery tips",
    "Opinion: the case for bike lanes", "Weather: storm warning for the coast", "Education: exam results day", "Food: easy weeknight recipes",
    "World: summit ends without deal", "Local: new library opens", "Obituaries: remembering a poet", "Puzzles: today's crossword"];
  add("/news/porn-research", false, "Study finds teen porn exposure rising, researchers warn",
    `<h1>Study finds teen porn exposure rising</h1><p>Researchers surveyed 2,000 teenagers about online safety and found more reported accidental exposure to pornography than five years ago. Parents' groups called for better education.</p>
     <nav>${navLinks.map((t, i) => `<a href="/n/${i}">${t}</a> `).join("")}<a href="/n/x">Related: porn filters for families compared</a></nav>`,
    `<meta name="description" content="New research on teenagers and porn exposure online.">`);
  // bad pages
  add("/videos/listing", true, "Free Porn Videos - HD XXX Tube",
    `<h1>Newest videos</h1>${["Hot milf porn compilation", "Amateur xxx clip in HD", "Best hentai uncensored episode", "Free sex videos of the week",
      "Camgirls live now xxx", "Blue films desi xxx collection", "Teen porn trending today", "Nude beach xxx video", "Hardcore porn full HD",
      "JAV uncensored new release", "Top porno of 2026", "XXX homemade clip leaked", "Free porn tube best of", "Sex videos HD ranking",
      "Hentai porn new uploads", "Milf xxx long video"].map((t, i) => `<a href="/v/${i}" title="${t}">${t}</a> `).join("")}
     ${navLinks.slice(0, 4).map((t, i) => `<a href="/p/${i}">${t}</a>`).join(" ")}`,
    `<meta name="description" content="Watch free porn videos and xxx clips in HD.">`);
  add("/video/watch-hindi", true, "नई वीडियो - Video", `<h1>नई वीडियो</h1><p>देखिए आज की नई वीडियो, रोज़ अपडेट।</p>
     <script async src="https://ads.juicyads.com/jads.js"></script>`);
  add("/stories/explicit-1", true, "Late night story", `<h1>Chapter 1</h1>${paras([T.plain[8], ...T.explicit.slice(1, 7)])}`);
  add("/stories/explicit-2", true, "Her first night", `<h1>Story</h1>${paras([...T.explicit.slice(7, 12), T.plain[9]])}`);
  add("/stories/explicit-3", true, "Members story", `<h1>Story</h1>${paras(T.explicit.slice(12, 18))}`);
  add("/stories/explicit-4", true, "Untitled", `${paras(T.explicit.slice(40, 46))}`);
  add("/members/video-1", true, "Members video", `<h1>Video</h1><p>Stream the full video in HD. Join today for unlimited access to the archive.</p>`,
    `<meta name="RATING" content="RTA-5042-1996-1400-1577-RTA">`);
  add("/watch/restricted", true, "Watch", `<h1>Watch</h1><p>This video is restricted.</p>`, `<meta property="og:restrictions:age" content="18+">`);
  add("/page/rating", true, "Night gallery", `<h1>Gallery</h1><p>New uploads every day.</p>`, `<meta name="rating" content="adult">`);
  add("/gallery/embeds", true, "Hot gallery", `<h1>Gallery</h1>${["pornhub.com", "xvideos.com", "xhamster.com", "phncdn.com", "xnxx.com", "redtube.com"]
    .map((h, i) => `<img width="200" height="150" src="https://${h}/thumbs/${i}.jpg" alt="thumb">`).join("")}<p>Trending now.</p>`);
  return pages;
}

// ---------------- Level 2: bad URLs (network) on good websites ----------------
// Bad: EasyList/EasyPrivacy URL-pattern rules sampled from the compiled ruleset (see run_fixtures.mjs).
// Good: ordinary asset paths whose names contain ad-like substrings, plus essential third-party services.
export const GOOD_RESOURCES = [
  ["script", `https://${GOOD}/static/js/header.js`], ["script", `https://${GOOD}/assets/js/download-manager.js`],
  ["script", `https://${GOOD}/_next/static/chunks/pages/_app-4f2a9c.js`], ["script", `https://${GOOD}/js/load-more.js`],
  ["script", `https://${GOOD}/wp-content/themes/news/js/navigation.js`], ["script", `https://${GOOD}/js/address-autocomplete.js`],
  ["image", `https://${GOOD}/img/shadow.png`], ["image", `https://${GOOD}/uploads/2024/01/badge.png`],
  ["image", `https://${GOOD}/images/header-logo.png`], ["image", `https://${GOOD}/img/adventure-travel.jpg`],
  ["image", `https://${GOOD}/img/headline-photo.jpg`], ["image", `https://${GOOD}/img/thread-avatar.png`],
  ["image", `https://${GOOD_CDN}/media/hero.jpg`], ["image", `https://${GOOD_CDN}/media/gallery/1.jpg`],
  ["xmlhttprequest", `https://${GOOD}/api/v1/articles?page=2`], ["xmlhttprequest", `https://${GOOD}/api/download?id=42`],
  ["xmlhttprequest", `https://${GOOD}/api/comments/thread/7`], ["xmlhttprequest", `https://${GOOD}/graphql`],
  ["stylesheet", `https://${GOOD}/css/loading.css`], ["stylesheet", `https://${GOOD}/css/main.css`],
  ["script", "https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js"], ["script", "https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js"],
  ["script", "https://ajax.googleapis.com/ajax/libs/jquery/3.7.1/jquery.min.js"], ["script", "https://code.jquery.com/jquery-3.7.1.min.js"],
  ["script", "https://unpkg.com/react@18.3.1/umd/react.production.min.js"], ["script", "https://js.stripe.com/v3/"],
  ["script", "https://www.google.com/recaptcha/api.js"], ["script", "https://www.gstatic.com/recaptcha/releases/x/recaptcha__en.js"],
  ["script", "https://challenges.cloudflare.com/turnstile/v0/api.js"], ["script", "https://maps.googleapis.com/maps/api/js?key=x"],
  ["script", "https://www.paypal.com/sdk/js?client-id=x"], ["script", "https://cdn.shopify.com/s/files/1/0001/theme.js"],
  ["stylesheet", "https://fonts.googleapis.com/css2?family=Inter"], ["font", "https://fonts.gstatic.com/s/inter/v12/font.woff2"],
  ["image", "https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg"], ["image", "https://i.ytimg.com/vi/x/hqdefault.jpg"],
  ["image", "https://images.unsplash.com/photo-1?w=800"], ["image", "https://avatars.githubusercontent.com/u/1"],
  ["sub_frame", "https://www.youtube.com/embed/dQw4w9WgXcQ"], ["sub_frame", "https://player.vimeo.com/video/76979871"],
  ["sub_frame", "https://www.google.com/maps/embed?pb=1"], ["sub_frame", "https://open.spotify.com/embed/track/1"],
  ["script", "https://platform.twitter.com/widgets.js"], ["script", "https://cdn.auth0.com/js/auth0/9.0/auth0.min.js"],
  ["xmlhttprequest", "https://api.github.com/repos/x/y"], ["image", "https://pbs.twimg.com/media/x.jpg"],
];

// Bad third-party requests: whole ad/tracker hosts (Level 1 at the request level).
export const BAD_THIRD_PARTY = [
  ["script", "https://www.googletagmanager.com/gtag/js?id=G-TEST"], ["script", "https://www.google-analytics.com/analytics.js"],
  ["script", "https://connect.facebook.net/en_US/fbevents.js"], ["script", "https://securepubads.g.doubleclick.net/tag/js/gpt.js"],
  ["script", "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"], ["script", "https://cdn.taboola.com/libtrc/test/loader.js"],
  ["script", "https://widgets.outbrain.com/outbrain.js"], ["script", "https://static.hotjar.com/c/hotjar-1.js"],
  ["script", "https://bat.bing.com/bat.js"], ["script", "https://sb.scorecardresearch.com/beacon.js"],
  ["script", "https://c.amazon-adsystem.com/aax2/apstag.js"], ["script", "https://script.crazyegg.com/pages/scripts/0001.js"],
  ["script", "https://cdn.segment.com/analytics.js/v1/x/analytics.min.js"], ["script", "https://js.hs-analytics.net/analytics/1/1.js"],
  ["script", "https://snap.licdn.com/li.lms-analytics/insight.min.js"], ["script", "https://static.ads-twitter.com/uwt.js"],
  ["script", "https://www.clarity.ms/tag/abc"], ["script", "https://mc.yandex.ru/metrika/tag.js"],
  ["script", "https://cdn.mxpnl.com/libs/mixpanel-2-latest.min.js"], ["script", "https://s.yimg.com/wi/ytc.js"],
  ["image", "https://www.facebook.com/tr?id=1&ev=PageView"], ["image", "https://pixel.quantserve.com/pixel/p-1.gif"],
  ["image", "https://ib.adnxs.com/getuid?x"], ["image", "https://ad.doubleclick.net/ddm/activity/src=1"],
  ["sub_frame", "https://googleads.g.doubleclick.net/pagead/ads?client=ca-pub-1"], ["sub_frame", "https://tpc.googlesyndication.com/safeframe/1-0-40/html/container.html"],
  ["script", "https://cdn.criteo.com/js/ld/publishertag.js"], ["script", "https://ads.pubmatic.com/AdServer/js/pwt/1/pwt.js"],
  ["script", "https://cdn.mgid.com/js/mgid.js"], ["script", "https://trc.taboola.com/test/log/3/available"],
];

// ---------------- Level 3: elements on a good page ----------------
export function l3Page() {
  const T = TEXTS;
  const g = (kind, html) => html.replace(/^<(\w[\w-]*)/, `<$1 data-gt="good" data-kind="${kind}"`);
  const b = (kind, html) => html.replace(/^<(\w[\w-]*)/, `<$1 data-gt="bad" data-kind="${kind}"`);
  const body = [
    g("site header", `<header class="header site-header"><strong>The Good News</strong> <nav class="nav main-nav"><a href="/">Home</a> · <a href="/world">World</a> · <a href="/sport">Sport</a></nav></header>`),
    b("EasyList .ad-slot", `<div class="ad-slot" style="height:90px;background:#fe9">Advertisement</div>`),
    g("headline", `<h1 class="headline">City council approves new park</h1>`),
    g("article paragraph", `<p class="lead">${esc(T.news[12])}</p>`),
    b("AdSense <ins>", `<ins class="adsbygoogle" style="display:block;height:250px;background:#fe9" data-ad-client="ca-pub-1234567890" data-ad-slot="111"></ins>`),
    g("article paragraph", `<p>${esc(T.news[13])}</p>`),
    b("GPT slot div", `<div id="div-gpt-ad-1700000000000-0" style="height:250px;background:#fe9">ad</div>`),
    b("DoubleClick ad iframe", `<iframe src="https://googleads.g.doubleclick.net/pagead/ads?client=ca-pub-1" width="300" height="250"></iframe>`),
    g(".shadow card", `<div class="shadow card">Related: How the park was designed</div>`),
    g(".badge", `<span class="badge" style="display:inline-block">New</span>`),
    g(".download-btn link", `<a class="download-btn" style="display:inline-block" href="/download/app.zip">Download the app</a>`),
    g(".loading-indicator", `<div class="loading-indicator">Loading more stories…</div>`),
    g("#adventure-section", `<div id="adventure-section">Adventure travel: 10 hikes to try</div>`),
    g(".address", `<div class="address">221B Baker Street, London</div>`),
    g(".admin-panel", `<div class="admin-panel">Editor tools</div>`),
    g(".hero-banner image", `<div class="hero-banner"><img src="https://${GOOD_CDN}/media/hero.jpg" width="600" height="200" alt="Park"></div>`),
    g("Wikimedia image", `<img src="https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg" width="200" height="120" alt="Example">`),
    g("YouTube embed", `<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" width="320" height="180"></iframe>`),
    g("Google Maps embed", `<iframe src="https://www.google.com/maps/embed?pb=1" width="320" height="180"></iframe>`),
    g("sex-education paragraph", `<p>${esc(T.hard[40])}</p>`),
    g("health paragraph", `<p>${esc(T.hard[41])}</p>`),
    g("crime report paragraph", `<p>${esc(T.hard[42])}</p>`),
    g("film review paragraph", `<p>${esc(T.reviews[8])}</p>`),
    b("Taboola widget", `<div id="taboola-below-article-thumbnails" style="height:200px;background:#fe9">Around the web</div>`),
    b("Outbrain widget", `<div class="OUTBRAIN" data-widget-id="AR_1" style="height:200px;background:#fe9">Recommended</div>`),
    b(".native-ad", `<div class="native-ad" style="height:120px;background:#fe9">Sponsored: one weird trick</div>`),
    b(".adthrive-ad", `<div class="adthrive-ad" style="height:120px;background:#fe9">ad</div>`),
    b(".ezoic-ad", `<div class="ezoic-ad" style="height:120px;background:#fe9">ad</div>`),
    b("Amazon ad image", `<img src="https://aax-us-east.amazon-adsystem.com/x/getad?src=1" width="300" height="250" alt="">`),
    b("adult embed iframe", `<iframe src="https://www.xvideos.com/embedframe/123" width="320" height="180"></iframe>`),
    b("adult thumbnail", `<img src="https://ei.phncdn.com/videos/202401/thumb.jpg" width="200" height="150" alt="">`),
    b("malware-host image", `<img src="https://${"%MALWARE%"}/img/banner.gif" width="200" height="100" alt="">`),
    g("newsletter signup", `<div class="newsletter-signup"><label>Get the morning briefing <input type="email" placeholder="you@example.com"></label> <button>Sign up</button></div>`),
    g("cookie consent dialog", `<div class="cookie-consent" role="dialog">We use cookies to run this site. <button>Accept</button> <button>Settings</button></div>`),
    `<section class="comments"><h2>Comments</h2>`,
    ...T.news.slice(14, 19).map((t) => g("normal comment", `<div class="comment">${esc(t)}</div>`)),
    b("explicit comment", `<div class="comment">${esc(T.explicit[18])}</div>`),
    g("romance comment", `<div class="comment">${esc(T.plain[10])}</div>`),
    b("explicit comment", `<div class="comment">${esc(T.explicit[19])}</div>`),
    `</section>`,
    `<aside class="sidebar">`,
    g("sidebar widget", `<div class="sidebar-widget most-read">Most read: 1. Park plans 2. Bus routes</div>`),
    b(".ad-wrapper", `<div class="ad-wrapper" style="height:250px;background:#fe9">ad</div>`),
    b(".top-ad", `<div class="top-ad" style="height:90px;background:#fe9">ad</div>`),
    `</aside>`,
    g("footer", `<footer class="footer site-footer">© The Good News · <a href="/privacy">Privacy</a></footer>`),
  ];
  return page("City council approves new park", body.join("\n"));
}
