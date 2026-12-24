// Friendchat 一键构建：源码 -> 单文件 -> dist/ + 部署 zip
// 用法：node scripts/build.mjs
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "no-signup");

// 1. 打包 JS（esbuild JS API，跨平台；iife，压缩）
buildSync({
  entryPoints: [join(src, "app.mjs")],
  bundle: true,
  minify: true,
  format: "iife",
  outfile: join(src, "app.js"),
});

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
mkdirSync(join(root, "cloudflare"), { recursive: true });
for (const dir of ["dist", "cloudflare"]) {
  // 只生成 chat.html：index.html 直出是已踩过的源码显示/强缓存坑，勿再生成
  writeFileSync(join(root, dir, "chat.html"), html);
}
copyFileSync(join(root, "cloudflare/_headers"), join(root, "dist/_headers"));
copyFileSync(join(root, "cloudflare/_redirects"), join(root, "dist/_redirects"));

// 4. 打 zip（chat.html + _headers + _redirects）；无 zip 命令（如 Windows）时跳过，
// dist/ 与 cloudflare/ 里的三个文件本身即可直接部署，构建不算失败
let zipped = true;
try {
  execSync("zip -j friendchat-site-v3.zip chat.html _headers _redirects", {
    cwd: join(root, "cloudflare"),
    stdio: "inherit",
  });
} catch {
  zipped = false;
  console.log("提示：未找到 zip 命令，已跳过打包；直接部署 dist/ 目录即可");
}
console.log(
  `构建完成：单文件 ${html.length} 字节，部署目录 dist/${zipped ? "，部署包 cloudflare/friendchat-site-v3.zip" : ""}`,
);
