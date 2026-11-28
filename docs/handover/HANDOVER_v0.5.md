# 项目交接文档 — HANDOVER v0.5（律所 Qwen 内外网模型预设）

- **项目名称**：连月专属律师工作台
- **版本**：`v0.5`
- **日期**：2026-11-28
- **基线**：`HANDOVER_v0.4.md`
- **代码仓库**：`/Volumes/external 4t/定制Harness项目`
- **本轮范围**：新增“律所模型－内网 / 外网”两套可选配置，接入个人 Key、思考等级、输出上限、文本工具调用与视觉请求；保留旧配置入口及当前默认选择。

---

## 一、本轮目标与设计取舍

用户提供律所自部署 `qwen3.8-flash` 的内外网地址及个人 Key，要求新增两套配置，不替换旧模型，也不改变当前默认选择。

实际实现采用独立预设和独立 Key：

1. 文本与视觉设置均新增 `律所模型－内网`、`律所模型－外网` 选项；原有 DeepSeek 与 OpenAI 兼容选项保留。
2. 选中预设后自动填入 `qwen3.8-flash` 和对应 OpenAI Base URL，无需律师手填。
3. 律所 Key 使用独立的 `lawFirmApiKey`，与原有 `chatApiKey` / `visionApiKey` 分开，避免保存律所 Key 时覆盖旧 Key；内外网共用该个人 Key。
4. 当前程序实际通过 OpenAI 兼容接口调用模型。Anthropic SDK Base URL 已随预设常量保留并在设置页展示，本轮没有新增 Anthropic SDK 调用链。
5. 现有 3090 常驻进程未重启；本轮没有改动真实案卷、SQLite 或既有持久化模型选择。

---

## 二、两套预设与共用参数

| 配置项 | 律所模型－内网 | 律所模型－外网 |
| --- | --- | --- |
| Provider 值 | `law-firm-intranet` | `law-firm-extranet` |
| OpenAI Base URL | `http://192.168.8.77:8000/v1` | `https://47.107.140.75:9443/v1` |
| Anthropic SDK Base URL | `http://192.168.8.77:8000` | `https://47.107.140.75:9443` |
| 模型 | `qwen3.8-flash` | `qwen3.8-flash` |

共用参数：

- 上下文窗口：`262144` tokens（输入与输出合计，作为预设元数据展示）。
- 最大输出：律所预设请求显式发送 `max_tokens: 16384`。
- 默认思考：律所预设请求显式发送 `reasoning_effort: "medium"`，不依赖服务端省略参数后的默认值。
- 图片：沿用现有 OpenAI `image_url` 数据内容发送，不传本地文件路径。
- 工具与流式：沿用通用 OpenAI 工具调用循环和流式增量处理。
- 内网地址纳入 RFC1918 私网识别；关闭“允许云端模型”时仍可使用内网，外网地址会被隐私策略阻止。

---

## 三、修改文件清单

### 共享配置

- `packages/shared/src/modelPresets.ts`：新增；定义两套律所预设、模型、双协议地址、上下文、输出上限和默认思考等级。
- `packages/shared/src/types.ts`：`ModelProviderKind` 新增两个律所值；`RuntimeSettingsPublic` 新增 `hasLawFirmKey`。
- `packages/shared/src/index.ts`：导出预设模块。

### 服务端

- `apps/server/src/config.ts`：新增独立 `lawFirmApiKey` 的加载、更新与持久化；公开设置只返回是否已配置，不返回 Key。
- `apps/server/src/modelProvider.ts`：按当前通道选择律所共用 Key；生成律所专用请求参数；识别本地与 RFC1918 内网地址；显示真实预设名称。
- `apps/server/src/dshBridge.ts`：通用直连请求使用当前实际模型和律所请求参数。
- `apps/server/src/archiveEngine.ts`：归档分类改用当前实际模型，不再误取 DeepSeek 别名。
- `apps/server/src/intakeEngine.ts`：跨案分拣同上。
- `apps/server/src/docParser.ts`：图片识别请求加入当前模型及律所默认参数，仍发送图片内容。
- `apps/server/src/commandRouter.ts`：节点解析请求统一使用模型默认参数。

### 前端与环境样例

- `apps/web/src/components/SettingsModal.tsx`：文本与视觉新增两个预设，自动填地址与模型；展示双协议地址及共用参数；新增独立律所个人 Key 输入。
- `.env.example`：新增 `LAW_FIRM_QWEN_API_KEY` 占位说明。
- 根目录 `.env`：写入用户本轮提供的个人 Key，权限设为 `0600`；该文件已由 `.gitignore` 排除。本文及代码均不记录真实 Key。

### 测试

- `apps/server/src/tests/modelProvider.test.ts`：新增预设地址、思考与输出参数、旧模型不受影响、内网识别共 4 项测试。

---

## 四、接口与兼容性

- 无新增或删除 HTTP API 路由。
- `PATCH /api/settings` 新增可选字段 `lawFirmApiKey`。
- `GET /api/settings` 新增公开布尔字段 `hasLawFirmKey`，不暴露密钥。
- 律所模型使用既有通用工具运行时；DeepSeek 仍可按原逻辑使用 DSH。
- 修复通用直连部分请求仍使用 `runtimeConfig.deepseekModel` 的旧问题，现在统一使用 `ResolvedModelConfig.model`。
- 旧模型选项和原有 Key 保留；没有向真实设置文件写入新的当前模型选择。

---

## 五、实际验证记录

### 5.1 构建与自动化测试

实际执行：

```bash
pnpm build
pnpm test
```

结果：

- shared、legal-mcp、server、web 全量构建通过；只有既有 Vite 大包体积警告。
- **21 / 21 测试通过，0 失败**，其中本轮新增 4 项。

### 5.2 隔离设置验证

使用项目内独立存储和 `3191` 端口启动隔离实例：

- 初始 `chatProvider = deepseek`、`chatModel = deepseek-flash`；律所 Key 已从本地 `.env` 成功读取。
- 内网和外网预设均能保存，文本与视觉地址正确，共用 Key 状态正确。
- 保存律所预设前后，旧 DeepSeek Key 的存在状态不变。
- 验证结束后已关闭临时服务，删除隔离存储与测试响应文件；未触碰真实案卷和真实持久化设置。

### 5.3 真实外网冒烟

使用用户提供的个人 Key 和最小虚构测试内容：

- 普通文本请求：HTTP 200，返回 `OK`；服务端实际响应模型标识为 `Qwen3.8-Flash-Next`。
- 流式工具调用：通过；流中收到 `get_test_status` 工具调用及 `[DONE]` 结束标记。
- 图片输入：连续使用 1×1 与标准 64×64 红色 PNG 测试，均为 HTTP 200，但模型分别回答未附带／未检测到图片。**因此本轮不能宣称图片识别已实测通过。**

### 5.4 内网冒烟与未测项

- `http://192.168.8.77:8000/v1/chat/completions` 实测连接后空响应，curl 返回 `Empty reply from server`、HTTP 000；内网链路未通过，需在律所内网环境继续排查。
- 未实测 Anthropic SDK `/v1/messages`；当前工作台业务请求不使用该通道。
- 未用真实案件材料做归档或问答，避免在验收前上传案卷。
- 外网视觉输入表现与“支持图片”的配置说明不一致，需部署方核查多模态路由或模型别名。

---

## 六、后续注意事项

1. 新版后端需在工作台重启后生效；本轮未擅自重启 3090 常驻服务。
2. 外网文本、流式和工具调用可先使用；图片材料暂不能因 HTTP 200 就视为识别成功，应检查返回文本是否真正基于图片。
3. 内网空响应与图片未识别属于本轮真实遗留问题，不应在后续交接中改写为已解决。
4. 个人 Key 只能放在本地 `.env` 或设置持久化文件中，禁止写入文档、代码、测试夹具或日志，也不要多人共用。
