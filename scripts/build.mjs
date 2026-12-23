// Friendchat 一键构建：源码 -> 单文件 -> dist/ + 部署 zip
// 用法：node scripts/build.mjs
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "no-signup");

// 1. 打包 JS（esbuild，iife，压缩）
execSync(
  `${join(root, "node_modules/.bin/esbuild")} ${join(src, "app.mjs")} --bundle --minify --format=iife --outfile=${join(src, "app.js")}`,
  { stdio: "inherit" },
);

// 2. 内联 CSS/JS 成单文件（脚本必须在 </body> 前，勿放 head）
let html = readFileSync(join(src, "index.html"), "utf8");
const css = readFileSync(join(src, "styles.css"), "utf8");
const js = readFileSync(join(src, "app.js"), "utf8");
html = html.replace(/<link[^>]*styles\.css[^>]*>/, () => `<style>${css}</style>`);
html = html.replace(/<script[^>]*app\.js[^>]*><\/script>/, "");
if (html.includes("styles.css") || html.includes("/app.js")) throw new Error("内联失败：仍有外部引用");
html = html.replace("</body>", () => `<script>${js}</script></body>`);
writeFileSync(join(src, "friendchat.html"), html);

// 3. 同步 dist/ 与 cloudflare/ 部署包
mkdirSync(join(root, "dist"), { recursive: true });
for (const dir of ["dist", "cloudflare"]) {
  // 只生成 chat.html：index.html 直出是已踩过的源码显示/强缓存坑，勿再生成
  writeFileSync(join(root, dir, "chat.html"), html);
}
copyFileSync(join(root, "cloudflare/_headers"), join(root, "dist/_headers"));
copyFileSync(join(root, "cloudflare/_redirects"), join(root, "dist/_redirects"));

// 4. 打 zip（chat.html + _headers + _redirects）
execSync("zip -j friendchat-site-v3.zip chat.html _headers _redirects", {
  cwd: join(root, "cloudflare"),
  stdio: "inherit",
});
console.log(`构建完成：单文件 ${html.length} 字节，部署包 cloudflare/friendchat-site-v3.zip`);
