# v0.56 交接文档：修复微信助理扫码二维码字段

日期 2026-12-01。基于 v0.55（提交 `07c605f`，标签 `v0.55`）。

## 背景与设计

用户实机反馈「微信扫码没用，只显示一串数字」，并提出是否要换技术实现路径（外挂 WorkBuddy）。排查后确认**不需要换路径**：不是通道或灰度问题，而是 v0.55 把协议字段用错了。

腾讯官方协议文档原句：「**客户端展示 qrcode_img_content。后续状态轮询使用 qrcode，不使用 qrcode_img_content。**」

- `get_bot_qrcode` 响应的 `qrcode` 只是给 `GET /ilink/bot/get_qrcode_status?qrcode=...` 用的轮询 token。本机实测值形如 `a22e571b385d98…`（32 位十六进制串）。
- `qrcode_img_content` 才是展示给用户扫的内容，本机实测值形如 `https://liteapp.weixin.qq.com/q/7GiQu1?qrcode=…&bot_type=3`；对该 URL 做 HEAD 探测返回 `Content-Type: text/html`，说明它**不是二维码图片 URL，而是要编码进二维码的微信 liteapp 链接**。

v0.55 把 `qrcode`（轮询 token）画成了二维码，微信扫一扫扫到纯文本字符串，因此「只显示一串数字」。修复后应把 `qrcodeImgContent` 编码成二维码，微信扫一扫才会打开 liteapp 触发 ClawBot 绑定。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/index.ts` | `GET /api/wechat/qrcode.png` 改用 `status.qrcodeImgContent \|\| status.qrcode` 生成 QR；响应加 `Cache-Control: no-store, no-cache, must-revalidate`，避免浏览器缓存旧图。 |
| `apps/server/src/wechatChannel/service.ts` | `requestWechatBind()` 去掉「已有二维码直接返回」短路，每次点击都重新取码，确保拿到按新逻辑生成的二维码；`startWechatChannel()` 在进程重启后若 `pendingQrcode` 未过期则**恢复 `bindLoop` 扫码轮询**（否则重启后扫码不会完成绑定），过期则清理。 |
| `apps/web/src/components/WechatAssistantCard.tsx` | 二维码 `<img>` 的 URL 加 `&src=imgcontent`，使修复后 URL 变化、强制重新加载新 PNG。 |
| `apps/server/src/tests/wechatRoutes.test.ts` | 新增回归：分别用 `qrcodeImgContent` 与 `qrcode` 生成 PNG，断言端点返回**前者**且不等于后者，并校验 `Cache-Control`。 |

接口无新增、无数据结构变更；`/api/wechat/*` 六个端点保持不变。

## 验证记录

- `npx pnpm build`：四包全量生产构建通过。
- `npx pnpm test`：服务端 **131/131**、Web **17/17** 全部通过（新增 1 项二维码字段回归）。
- 正式 3090 重启后实证：
  - `/api/wechat/qrcode.png` 返回 `200 / image/png` 与 `Cache-Control: no-store…`；
  - 下载 PNG 与 `QRCode.toBuffer(qrcodeImgContent)` 字节**完全一致**，与 `QRCode.toBuffer(qrcode)` **不一致**；
  - 重启后 `/api/wechat/status` 自动从 `unbound` 恢复为 `qr_pending`（「已恢复扫码轮询」），二维码仍为 `qrcodeImgContent` URL。
- `git diff --check` 通过（提交前执行）。

## 未测项

- **真机扫码绑定仍未验证**：需要用户手机微信 ≥ 8.0.70 且「我 → 设置 → 插件」中可见 ClawBot（灰度资格）。本轮只验证了本机生成的二维码内容与协议一致。
- 扫码后微信 liteapp 页面、`get_qrcode_status` 的 `confirmed` 真实响应、`need_verifycode` 与 `-14` 分支仍待真机校准。

## 新发现的坑或约束

1. **`qrcode` 与 `qrcode_img_content` 绝不能混用**：前者是轮询 token（微信扫出来是纯文本），后者才是展示内容且通常是微信 liteapp 链接（不是图片 URL，必须编码成 QR）。这是 v0.55 扫码失败的唯一根因。
2. **扫码轮询 `bindLoop` 是内存态**：进程重启后若不清掉或恢复 `pendingQrcode`，用户会看到一张「能扫但没人处理」的二维码。已在 `startWechatChannel()` 恢复轮询。
3. 二维码 PNG 必须 `no-store`：修复前后 URL 相同，缓存会让用户继续看到旧图；前端另加 `&src=imgcontent` 强制换 URL。
4. 关于「换技术路径 / 外挂 WorkBuddy」：本轮结论是**不换**。字段错误已定位并修复，方案 A 的通道（微信 ClawBot / iLink）本身自洽。若真机仍失败，再评估外挂 WorkBuddy：其代价是助理人格与上下文属于 WorkBuddy、需 WorkBuddy 常开、harness 只能作为 MCP/工具后端被间接调用，不是「harness 自己的微信助理」。

## 遗留待办与下一轮优先级建议

1. **用户实机复测**：刷新工作台页面 → 设置 → 本机环境 → 微信助理 → 点「刷新二维码」重新取码 → 手机微信扫一扫。
2. 若仍失败，按卡片「最近错误」与 `/api/wechat/status` 的 `detail` 校准 `ilinkClient.ts`；真实扫码状态枚举与字段按返回体调整（微信侧逻辑集中在 `apps/server/src/wechatChannel/ilinkClient.ts` 一个文件）。
3. 真机确认 ClawBot 灰度不可见时，再评估外挂 WorkBuddy 或改用微信客服官方 API（后者需企业主体与备案域名，成本明显更高）。
4. v0.55 交接文档列出的 P1/P2（起草真正生成、归档正式入卷、顶栏状态点、离线补执行、launchd 常驻）优先级不变。
