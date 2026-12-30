// Standalone document uses CSP hashes. No remote scripts or runtime bridge.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import { createHash } from "node:crypto";
const input = (name) => readFileSync("dist/" + name, "utf8");
const digest = (s) => "'sha256-" + createHash("sha256").update(s).digest("base64") + "'";
const js = input("app.js").replaceAll("</script", "<\\/script");
const css = input("app.css");
const mark = "data:image/svg+xml;base64," + Buffer.from(input("mark.svg")).toString("base64");
const html = input("index.html")
  .replace(/^[ \t]*<link rel="(?:manifest|icon|apple-touch-icon)"[^>]+>\r?\n/gm, "")
  .replace('<link rel="stylesheet" href="./app.css" />', () => "<style>" + css + "</style>")
  .replace(/^[ \t]*<script defer src="\.\/app\.js"><\/script>\r?\n/m, "")
  .replace("</body>", () => "<script>" + js.replaceAll("./mark.svg", mark) + "</script></body>")
  .replace("script-src 'self'", () => "script-src " + digest(js.replaceAll("./mark.svg", mark)))
  .replace("style-src 'self'", () => "style-src " + digest(css))
  .replace("worker-src 'self'", "worker-src 'none'")
  .replace("img-src 'self'", "img-src data:")
  .replace("connect-src 'self' https: http://localhost:* http://127.0.0.1:*", "connect-src https:");
mkdirSync("build/ios", { recursive: true });
cpSync("platforms/ios", "build/ios", {
  recursive: true,
  filter: (path) => !/(^|[\\/])(xcuserdata|DerivedData|\.DS_Store)$/.test(path),
});
writeFileSync("build/ios/PrivateChannelsClient.html", html);
