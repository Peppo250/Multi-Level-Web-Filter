// HTTPS fixture server. Chromium is started with --host-resolver-rules mapping EVERY hostname to this
// server, so fixtures can use real domain names (good and bad) while staying fully offline and deterministic.
// Every request that reaches the server is logged: a request missing from the log was blocked by the extension.
import https from "node:https";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CERT_DIR = join(ROOT, "build", "test-cert");

function cert() {
  const key = join(CERT_DIR, "key.pem"), crt = join(CERT_DIR, "cert.pem");
  if (!existsSync(crt)) {
    mkdirSync(CERT_DIR, { recursive: true });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
      "-days", "30", "-subj", "/CN=mlwf-test"], { stdio: "ignore" });
  }
  return { key: readFileSync(key), cert: readFileSync(crt) };
}

const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const PNG_BOX = Buffer.from( // 8x8 solid grey png
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzIAAAABlBMVEW7u7v///+fs8VOAAAAC0lEQVQI12NgQAcAABAAAZnLMbcAAAAASUVORK5CYII=", "base64");

export function startServer(routes) {
  const log = [];
  const server = https.createServer(cert(), (req, res) => {
    const host = (req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
    const url = new URL(req.url, `https://${host}`);
    log.push({ host, path: url.pathname + url.search, t: Date.now() });
    const hit = routes(host, url);
    if (hit) {
      res.writeHead(hit.status || 200, { "content-type": hit.type || "text/html; charset=utf-8", "cache-control": "no-store", ...(hit.headers || {}) });
      return res.end(hit.body);
    }
    // Defaults by extension so any subresource "works" when it is not blocked.
    const p = url.pathname.toLowerCase();
    const type = /\.(png|gif|jpe?g|webp|svg)$/.test(p) || /pixel|\/tr\b|beacon|collect/.test(p) ? "image/png"
      : /\.css$/.test(p) ? "text/css" : /\.(m?js)$/.test(p) || /\/js\b|gtag|tag\.js/.test(p) ? "application/javascript" : "text/html; charset=utf-8";
    const body = type === "image/png" ? (/pixel|\/tr\b|beacon|collect/.test(p) ? PNG_1x1 : PNG_BOX)
      : type === "text/html; charset=utf-8" ? `<!doctype html><html><head><title>${host}</title></head><body style="margin:0;background:#cde"><h1>Page served by ${host}</h1><p>Fixture page for ${url.pathname}</p></body></html>`
      : "";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store", "access-control-allow-origin": "*" });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    resolve({
      port: server.address().port,
      log,
      saw: (host, pathPrefix = "") => log.some((e) => e.host === host && e.path.startsWith(pathPrefix)),
      clear: () => { log.length = 0; },
      close: () => new Promise((r) => server.close(r)),
    });
  }));
}
