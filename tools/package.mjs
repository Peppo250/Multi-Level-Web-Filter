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
// Windows: the system bsdtar writes zip (-a). Elsewhere: Info-ZIP's `zip`. (GNU tar cannot write zip.)
if (process.platform === "win32") {
  const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-a", "-c", "-f", out, "-C", join(ROOT, "extension"), "."], { stdio: "inherit" });
} else {
  execFileSync("zip", ["-r", "-q", out, "."], { cwd: join(ROOT, "extension"), stdio: "inherit" });
}
console.log(out);
