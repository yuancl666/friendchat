# Friendchat 项目移交资料

## 项目是什么
匿名随机匹配聊天工具。免注册、无账号、无自有服务器：陌生人聊天走公共 Nostr 中继，消息刷新/离开即消失；好友消息端到端加密暂存公共中继。
- 线上站：https://friendchat-app.pages.dev （/chat）
- 源码仓库：https://github.com/yuancl666/friendchat （MIT 开源）

## 权限移交边界（重要）
- **开发/迭代权限**：通过 GitHub 仓库移交。新维护者 Fork 后提 PR，或由仓库所有者邀请为协作者。
- **Cloudflare 账号密码由所有者自行管理，永不移交**。线上站部署在所有者 Cloudflare Pages 项目 `friendchat-app`。
- **部署权限移交方式**：所有者在 Cloudflare 后台创建 API Token，权限仅 `Cloudflare Pages: Edit`、仅限该账户，私下交给新维护者。新维护者用 `wrangler pages deploy` 或 Pages API 部署到同一项目；所有者可随时撤销 token 收回部署权。Token 不得写入仓库、聊天或公开渠道。
- **不移交任何个人信息、账号密码、API token**。仓库已脱敏，提交前必须复查脱敏。

## 技术结构
- 唯一源码：`no-signup/`（app.mjs / i18n.mjs 8 语言 / index.html / styles.css）
- 构建：`npm install && node scripts/build.mjs` → dist/ 单文件站 + 部署包
- 部署：静态站部署到 Cloudflare Pages（或任意静态托管）；`cloudflare/_headers`、`_redirects` 必须保留（Content-Type 与 / → /chat.html 302）
- 传输：Nostr kind-20000 临时事件，公共中继 relay.damus.io / relay.primal.net / relay.snort.social / relay.ditto.pub / nos.lol / nostr.mom
- 匹配 topic `friendchat-muse-no-signup-v22`，在线状态 topic `friendchat-presence-v1`
- 好友：NIP-44 加密、kind 1059+4 双通道、expiration 标签；本地身份密钥在 localStorage

## 已定版产品规则（不要擅自改）
- 陌生人聊天：消息保留至刷新/离开，无服务器存储、无删除按钮、无倒计时
- 好友上限 10；解锁条件：总消息≥10 且双方各≥3，双方同意，邀请聊天结束后 1 分钟内有效
- 好友消息：双方合计最多 30 条（超出覆盖最旧）、最多暂存 12 小时、清空立即双删且不退出对话、无二次确认
- 清空/删除标准：公共中继存储删不删由中继决定，客户端墓碑拒收——双方永不显示已删消息；对方上线补发清空通知；打开网站先同步清空通知再显示消息（防闪现）
- 在线状态：无分享开关、无最后在线；离线/在线/正在输入三态
- 联系方式：好友间允许邮箱，拦截链接/电话/社交账号
- 护照：195 个主权国家印章；地区选择与护照解耦
- 心跳设计暂不动（用户少）；中国大陆访问维持现状，不做 ICP/自定义域名/中继代理

## 验证要求（每次改动）
1. 构建成功，产物与部署一致（scripts/verify.mjs）
2. 真实浏览器渲染验证，不能只看 HTTP 200
3. 匹配/消息类改动需双客户端实测（含对方侧、刷新后、重连后）
4. 推送前全仓脱敏扫描：无账号 ID、邮箱、电话、token、个人昵称

## 待定事项
- 地区筛选：未知国家用户放行、对方地区偏好未存储，双向校验未生效（严格/宽松/暂缓未定）
- 护照 toast 与陌生人来源消息仍用国旗 emoji，是否换服务器国旗图未定
- 每日静默健康检查未定

## 协作流程
Issue 提需求 → PR 改代码 → 审查（脱敏/构建/双端测试）→ 合并 → 所有者侧部署同一链接 → 线上验证。
