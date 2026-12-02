# v0.91 法院短信专用下载 PDF，拦截网页伪附件

验收日期为 2026-12-02，基线为 v0.90。用户报告微信助手收到东莞法院短信后没有下载法院文书，反而生成了 `zxfw.bin`，属于严重格式与交付错误。

## 一、实际记录与根因

正式微信记录中，同一条“广东省东莞市中级人民法院 /（2026）粤19民终12959号”短信连续两次得到：

- 文件名 `zxfw.bin`；大小 801 字节（界面显示 1 KB）；
- 后续识别结果为“.bin 格式不支持、无法识别文书”；
- 只读核验实际文件头为 `<!DOCTYPE html>`，内容是 `zxfw.court.gov.cn` 的单页应用首页 HTML，并非 PDF。

短信完整 URL 中 `qdbh/sdbh/sdsin` 三个参数均存在。助手最近记录只显示 `qdbh=9` 是因为 `command` 字段截断到 120 字，不是参数缺失。

根因是 `wechatChannel/commandAdapter.ts` 对任意 `http(s)` 链接一律先走通用 `downloadUrl()`，没有调用项目已有的 `smsDelivery.ts` 法院专用链路。于是入口网页被当作附件保存，文件扩展名检测只能兜底为 `.bin`，后续 OCR/结构化自然无法处理。

使用原链接对专用 API 做只读验证，`downloadZxfwDocuments()` 成功返回：

- `法庭调查通知（二审诉中）.pdf`
- 121,085 字节
- 文件头 `%PDF-`
- 无下载失败项

## 二、修复设计

1. **法院链接必须走专用通道**
   - 在通用下载之前调用 `extractDeliveryLink()`；`kind === 'zxfw'` 时进入 `downloadZxfwDocuments()`。
   - 专用 API 返回的文件再次校验 `.pdf` 文件名和 `%PDF-` 魔数后才写入本机私有暂存区。
   - 不再把全国法院统一送达平台首页当成附件；专用通道失败也不回退为下载 HTML。

2. **多份文书整批处理**
   - 新增 `pendingArchiveBatches[from_user_id]`，保留原单文件 `pendingArchives` 兼容路径。
   - 多份 PDF 同名时自动追加 `（2）` 等后缀，文件路径包含时间戳和序号，绝不覆盖。
   - 回复“确认”保留整批，回复“取消”丢弃整批；每份都登记到 `downloadedFiles`，不再只处理第一份。
   - 后台识别按顺序逐份执行，避免并发回写覆盖状态；MinerU 仍复用既有串行队列。
   - `persistAnalysis()` 同时更新单件与整批待确认记录。

3. **HTML 双重拦截**
   - 通用下载识别 `text/html`、`<!DOCTYPE html>` 和 `<html>` 后直接报错，不生成 `.bin` 附件。
   - `confirmArchive()` 增加同样的内容核验，历史错误的 HTML `.bin` 暂存件也不能再被确认保留。
   - 整批确认先核验全部文件，再移动任何文件，防止半批成功。
   - 本轮不删除原始 801 字节错误文件，保留排查证据；用户重新发送原短信时，新批次会替换旧待确认槽位。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 全国法院链接接入专用 PDF API；新增法院多文件保存、批次结果、HTML 下载/确认拦截 |
| `apps/server/src/wechatChannel/service.ts` | 新增整批确认/取消、批量登记与顺序后台识别；解绑时同步清理批次状态 |
| `apps/server/src/wechatChannel/store.ts` | 新增向后兼容的 `pendingArchiveBatches` 私有状态 |
| `apps/server/src/wechatChannel/documentIntake.ts` | 后台分析结果回写整批待确认记录 |
| `apps/server/src/tests/wechatFileDelivery.test.ts` | 新增法院专用通道、同名多 PDF、整批确认、HTML 下载/历史暂存拦截回归 |

## 四、接口与数据结构

- 无新增 HTTP API，无数据库迁移，无环境变量变化。
- 微信私有状态新增可选 `pendingArchiveBatches: Record<string, PendingArchive[]>`；旧状态文件缺省自动回退为 `{}`，原 `pendingArchives` 保持不变。
- `CommandResult` 新增 `pendingArchiveBatch`、`downloadedFiles`、`deferredIntakes`，原单件字段继续兼容普通下载。
- 法院文件仍只写 `~/.litigation-harness/wechat-inbox` 私有暂存区；确认前不进入案卷，确认后也需用户另行另存，绝不移动真实案卷目录。

## 五、已实测项

- 法院/微信文件定向回归：**41 项通过、0 失败**。
- 原始东莞法院链接专用 API 只读核验：取得真实 `法庭调查通知（二审诉中）.pdf`，121,085 字节，`%PDF-`，无失败项。
- 使用修复后的真实 `handleWechatCommand` 对原始短信做隔离端到端验证：
  - 返回“已通过法院送达专用通道下载 1 份 PDF”；
  - 文件名、大小与专用 API 一致；
  - 暂存文件魔数为 `%PDF-`；
  - 产生 `pendingArchiveBatch`，不再产生 `zxfw.bin`。
- 多份同名 PDF 分别落盘、整批确认登记、确认时不重新下载、历史 HTML 暂存件拒绝确认且原件保留等自动化测试通过。
- `npx pnpm test:all`：**578 项通过、0 失败**（服务端 389、Web 77、法律 MCP 3、Python 108、执行金额计算表 1）。
- `npx pnpm build`：shared、legal-mcp、server、web 四包构建通过；仅保留既有大 chunk 提示。
- 验证过程中未调用真实模型或 OCR，未写真实案卷或正式数据库；隔离端到端临时目录已清理。

## 六、未测项与上线提示

- 正式 3090 未重启，远端未推送，未向真实微信重发消息。本轮只有本地提交与真实法院 API 只读验证。
- 旧 `zxfw.bin` 是历史错误记录，不会自动转换成 PDF；上线后应重新发送原始法院短信或链接，由专用通道重新取得 PDF。
- 在历史错误暂存件未被新批次替换前，如直接回复“确认”，系统会明确拒绝保留 HTML，不会再把它登记为法院文书。
- 其他法院平台若仍需验证码/浏览器交互，维持既有手动下载提示，不凭空拼接下载地址。

## 七、本地提交

- `96b149f v0.91 fix: 法院短信专用下载PDF并拦截网页附件`
- 本交接与发布记录另作 `v0.91 docs` 本地提交，并据此创建 annotated tag `v0.91`；未执行 `git push`。
