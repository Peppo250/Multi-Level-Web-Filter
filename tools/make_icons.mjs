// Renders the extension icon (a shield with three bars = three filter levels) to PNG at the sizes Chrome needs.
import { chromium } from "playwright";
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <path d="M64 6 L114 24 V60 C114 92 92 113 64 122 C36 113 14 92 14 60 V24 Z" fill="#2457c5"/>
  <path d="M64 6 L114 24 V60 C114 92 92 113 64 122 Z" fill="#1b46a3"/>
  <rect x="38" y="40" width="52" height="10" rx="5" fill="#fff"/>
  <rect x="44" y="59" width="40" height="10" rx="5" fill="#fff"/>
  <rect x="50" y="78" width="28" height="10" rx="5" fill="#fff"/>
</svg>`;
const browser = await chromium.launch();
for (const size of [16, 32, 48, 128]) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: `extension/icons/icon${size}.png`, omitBackground: true });
  await page.close();
}
await browser.close();
