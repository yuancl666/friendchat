# 架构

## 线上版（no-signup，唯一真源）

- 纯静态单文件页面，托管于 Cloudflare Pages 项目 `friendchat-app`，固定链接 https://friendchat-app.pages.dev ，根路径 302 跳 `/chat`。
- 无账号、无自有服务器：匹配与消息走公共 Nostr 中继的临时事件（kind 20000），中继只转发不保存聊天正文；截图无法阻止（页面已明示）。
- 中继列表见 `no-signup/app.mjs` 的 `RELAYS`（damus / primal / snort / ditto / nos.lol / nostr.mom）。公共中继无可用性保证，匹配偶尔可能慢或失败。
- 匹配：同时邀请所有等待中的陌生人，先响应者胜；邀请超时 2.5 秒；心跳 1 秒；实测约 0.9 秒进入聊天。最近聊过的人 20 秒冷却。
- 消息：直显（无“点击查看”），保留至页面刷新/离开后自动清空（2026-12-15 起，无倒计时）。
- 在线总人数（实时，maintainer 2026-12-11 要求）：页面打开即上报，2 秒心跳，6 秒无心跳判定离开，关页面发离开信号；按会话计数。已实测 5→6→5 无刷新增减。
- 国家/地区：浏览器端查 `get.geojs.io` 粗粒度国家码，仅共享国家码。
- 国际化：8 语言下拉（English/简体中文/繁體中文/Español/Português/Français/日本語/العربية），全 UI 翻译含动态文案与国家名，`localStorage` 持久化，首访按浏览器语言自动识别；阿拉伯语正文 RTL、顶栏保持 LTR 一致。
- 设计：深色网格 + 青/紫霓虹 + 玻璃面板，整页一屏不滚动（1440×900、1280×720、390×844 已验）。

## 未上线版（仅参考）

- `src/worker.js`：Cloudflare Worker + Durable Object 匹配器版，含举报/封禁等。maintainer 已要求去掉举报/屏蔽/结束按钮，线上版不含这些；此版不要直接部署。
- WebRTC/Trystero、MQTT 方案均已实测公开环境匹配失败，勿重试；Nostr 临时事件是最终方案。
