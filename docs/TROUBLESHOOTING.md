# 故障排查

## 打开显示 HTML 源码
原因：控制台上传资产无 Content-Type，或 `_headers` 规则没覆盖实际路径（干净 URL 无 `.html` 后缀），或浏览器缓存了旧源码响应。
处理：确认 `_headers` 是 `/*` 规则；`node scripts/verify.mjs` 查类型；在 maintainer Chrome 强制刷新/加参数对比；仍不行就换新文件名路径绕缓存（先例：index→app→chat）。

## 匹配不上 / 一直寻找陌生人
先确认至少两个客户端在线（看在线总人数）；公共 Nostr 中继偶发不可用，换网络或稍等重试。不要改回 WebRTC/MQTT（已实测失败）。

## 在线人数不准/延迟
检查心跳逻辑：打开即上报、2 秒心跳、6 秒过期、pagehide 离开信号。旧版本客户端按旧口径计数，过渡期数字可能略有出入。

## 改了没生效
确认部署的是最新 zip、项目是 `friendchat-app`、生产环境；页面带 no-cache，仍旧样多为浏览器缓存，强制刷新。
