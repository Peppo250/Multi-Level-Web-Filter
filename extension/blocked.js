// Block page shown for Level 1 (website) and Level 2 (webpage) blocks.
const q = new URLSearchParams(location.search);
const level = q.get("level") || "1";
const cat = q.get("cat") || "";
const CATS = {
  adult: "adult content",
  malware: "malware distribution",
  phishing: "phishing / credential theft",
  user: "your own block list",
};
document.getElementById("level").textContent = level === "2" ? "Level 2 · Page blocked" : "Level 1 · Website blocked";
document.getElementById("headline").textContent = level === "2" ? "This page is blocked" : "This website is blocked";
document.getElementById("reason").textContent = level === "2"
  ? `Reason: ${q.get("reason") || CATS[cat] || "unsafe page"}.`
  : `This website is listed for ${CATS[cat] || "unsafe content"}.`;
document.body.dataset.level = level;
document.body.dataset.cat = cat;
const show = (u) => { if (u) document.getElementById("url").textContent = u; };
show(q.get("url"));
if (!q.get("url") && chrome.runtime?.sendMessage) {
  chrome.runtime.sendMessage({ type: "blockedInfo" }, (r) => { void chrome.runtime.lastError; show(r && r.url); });
}
document.getElementById("back").addEventListener("click", () => {
  if (history.length > 1) history.back(); else location.href = "about:blank";
});
