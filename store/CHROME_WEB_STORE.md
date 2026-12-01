# Chrome Web Store submission kit

Upload `dist/multi-level-web-filter-v<version>.zip` (`node tools/package.mjs`) from the
[Developer Dashboard](https://chrome.google.com/webstore/devconsole). A developer account costs a one-time US$5,
and the account owner must submit it themselves. Because the extension asks for `<all_urls>`, expect an in-depth
review (usually a few days).

## Listing

**Name:** Multi-Level Web Filter

**Summary (≤132 chars):**
Three-level filter: blocks bad websites, bad pages on good sites, and ads, trackers and explicit content inside pages.

**Category:** Privacy & Security (or "Tools")

**Description:**

> Multi-Level Web Filter cleans the web at three levels:
>
> • Websites: ad and tracking servers, adult sites, and malware and phishing hosts are blocked before anything loads.
> • Pages: ad and tracking URLs on normal websites are blocked, and adult pages on general sites (self-declared 18+ pages, explicit pages, adult video listings) are replaced by a block page.
> • Elements: ad slots, sponsored widgets, tracking pixels, script popups, media from adult sites and explicit paragraphs are removed from otherwise good pages.
>
> It is built to avoid breaking things. Pages about sensitive topics (health, sex education, news, encyclopedias) stay open. Logins, payments, video players, maps and consent dialogs keep working. Every block list was reviewed against the 10,000 most popular websites.
>
> Everything runs on your device. Nothing you browse is sent anywhere.
>
> Per site, from the toolbar: see what was blocked at each level, Trust a site (turn filtering off for it), or Block a site.
>
> Filter lists: EasyList, EasyPrivacy, uBlock Privacy, AdGuard DNS filter, StevenBlack adult lists, URLhaus/PhishTank-derived malware and phishing lists.

**Screenshots (1280×800):** a news page before/after, the block page, and the popup. Before/after captures are
produced by `npm run test:live` in `test-results/live/`.

## Single purpose

Filtering unwanted web content (ads, trackers, malicious sites and adult content) at the website, page and
element level.

## Permission justifications

| Permission | Why |
|---|---|
| `declarativeNetRequest` | Blocks requests to ad, tracker, malware, phishing and adult hosts and URLs, using static rule sets. |
| `declarativeNetRequestFeedback` | Shows the per-tab count of blocked requests in the popup. |
| `scripting` | Injects the element-hiding stylesheet (ad slots) into each frame. |
| `storage` | Saves the on/off switch and the user's trusted / blocked site lists. |
| `tabs` | Closes ad popups opened by page scripts, and reads the active tab's address for the popup. |
| `webNavigation` | Detects popups opened by page scripts and shows the original address on the block page. |
| Host permission `<all_urls>` | Content filtering has to run on every website the user visits. |

## Privacy practices (dashboard answers)

* Collects user data: **No.** All filtering is local, and no network requests are made by the extension itself.
* Remote code: **No.** All code and data ship inside the package.
* Data sold or transferred: **No.**
