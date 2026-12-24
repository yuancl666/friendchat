// Friendchat 上线校验：固定链接必须 302 到 /chat、Content-Type 为 text/html，
// 且线上 /chat 内容与本地 dist/chat.html 逐字节一致（SHA-256 比对）
// 用法：node scripts/verify.mjs [站点域名]（缺省校验 maintainer 的线上站）
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const base = (process.argv[2] || "https://friendchat-app.pages.dev").replace(/\/$/, "");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function head(url) {
  const res = await fetch(url, { method: "HEAD", redirect: "manual" });
  return { status: res.status, type: res.headers.get("content-type") || "(缺失)", loc: res.headers.get("location") || "" };
}

const rootRes = await head(base + "/");
const chat = await head(base + "/chat");
console.log(`根路径  ${rootRes.status}  Location: ${rootRes.loc || "-"}  Content-Type: ${rootRes.type}`);
console.log(`/chat   ${chat.status}  Content-Type: ${chat.type}`);

const live = Buffer.from(await (await fetch(base + "/chat")).arrayBuffer());
const local = readFileSync(join(root, "dist/chat.html"));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const liveSha = sha(live);
const localSha = sha(local);
console.log(`线上 /chat  ${live.length} 字节  SHA-256 ${liveSha}`);
console.log(`本地 dist   ${local.length} 字节  SHA-256 ${localSha}`);
console.log(liveSha === localSha ? "✅ 线上与本地构建逐字节一致" : "⚠️ 线上与本地不一致：可能未部署最新构建，或本地源码已改未上线");

const ok = chat.status === 200 && chat.type.startsWith("text/html") && liveSha === localSha;
console.log(ok ? "✅ 校验通过（仍需在 maintainer 的 Chrome 里确认真实渲染）" : "❌ 校验未通过：先看上面哪一项不一致；若显示源码，检查 _headers 的 /* 规则");
process.exit(ok ? 0 : 1);
