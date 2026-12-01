// Packages extension/ into dist/multi-level-web-filter-v<version>.zip (the file uploaded to the Chrome Web Store
// and attached to GitHub releases). manifest.json sits at the zip root, as the store requires.
import { readFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(ROOT, "extension", "manifest.json"), "utf8"));
mkdirSync(join(ROOT, "dist"), { recursive: true });
const out = join(ROOT, "dist", `multi-level-web-filter-v${version}.zip`);
if (existsSync(out)) rmSync(out);
// bsdtar (Windows 10+, macOS) and GNU tar with -a both write zip archives from the extension folder's contents
execFileSync("tar", ["-a", "-c", "-f", out, "-C", join(ROOT, "extension"), "."], { stdio: "inherit" });
console.log(out);
