# 部署手册

## 自行部署（克隆本仓库的人看这里）

1. `npm ci && npm run build`，产物在 `dist/`（`chat.html` + `_headers` + `_redirects`）
2. 把 `dist/` 部署到支持 `_redirects`/`_headers` 的静态托管（如 Cloudflare Pages、Netlify），`/` 会 302 到 `/chat.html`
3. 普通静态托管不支持跳转时，把 `dist/chat.html` 改名为 `index.html` 再部署
4. 校验自己的站点：`node scripts/verify.mjs https://你的域名`（不带参数时校验的是 maintainer 的线上站）

下面是 maintainer 自己线上站的发布流程，克隆者无需照做。

## 固定信息（maintainer 线上站）

- 线上链接：https://friendchat-app.pages.dev （长期有效，无有效期，永远更新此链接）
- Cloudflare Pages 项目：`friendchat-app`（maintainer 自己的账号，控制台已登录其 Chrome）
- 部署包：`cloudflare/friendchat-site-v3.zip`，内含 `chat.html` + `_headers` + `_redirects`
- `_headers`：`/*` 全路径 `Content-Type: text/html; charset=utf-8` + `Cache-Control: no-cache`
- `_redirects`：`/ -> /chat.html 302`、`/app -> /chat.html 302`

## 每次发布

1. `node scripts/build.mjs`
2. Cloudflare 控制台 → Workers & Pages → `friendchat-app` → Create deployment → 上传 zip → Save and deploy
3. `node scripts/verify.mjs`
4. maintainer 的 Chrome 打开固定链接，确认渲染为界面；涉及匹配/消息时双客户端实测
5. `docs/CHANGELOG.md` 记一行，zip 快照存 `releases/`

## 为什么是 chat.html + 跳转

控制台上传的资产不带 Content-Type，最早的 `index.html` 直出在 maintainer 浏览器里显示源码且强缓存。现方案用新路径 `chat.html` 绕开旧缓存，`_headers` 的 `/*` 规则补齐类型。不要改回 index 直出，不要用 `/*.html` 规则（匹配不到 `/chat` 这种无后缀 URL）。

## 历史托管（已弃用）

- ship.place 匿名部署：每次新链接、7 天过期，maintainer 2026-12-11 明确拒绝此模式。旧链接勿再发。
