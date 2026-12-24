# 文件夹类型标记、案件唯一标识与坚果云能力凭证协作 Spec

- **文档版本**：v1.0
- **起草日期**：2026-12-24
- **工作台基线**：v0.160（`7422a11`）
- **所属模块**：Layer 0（共享底座）+ 模块 2（案件扫描与管理）+ 模块 3（团队办案日志与多用户任务）
- **配套文档**：[ALIYUN_TEAM_COLLAB_SPEC.md](ALIYUN_TEAM_COLLAB_SPEC.md)（v1.4，中央事务/版本/备份底座）· [AI_WORK_DISCIPLINE.md](AI_WORK_DISCIPLINE.md) · [modules.md](architecture/modules.md)
- **当前状态**：设计规范稿（待律师拍板 §9 决策项后分期实施）；本轮未改动生产代码、未部署云端、未切换 `COLLAB_MODE=local`。

---

## 0. 一页纸总览（业务视角）

用 4 句话概括整套设计：

1. **认人（鉴权）**：阿里云服务器保存成员名单与个人 Key 的 SHA-256 哈希；每位同事分配固定 `memberUuid` 和个人 Key（一人多台电脑可分领多把 Key），存在各人电脑本机私有 `0600` 文件中，**绝不进入坚果云**。
2. **认案（外标记）**：案卷物理文件夹名称中只要出现 **`【民事】`、`【刑事】`、`【法顾】`、`【专项】`、`【破产】`** 之一，系统即 100% 确定性识别为对应类型的正式案件，无需 AI 猜测；**反向在工作台移出案件或修正分类时，系统自动修改物理文件夹名称，消除或替换对应标记**。
3. **认同一案 + 控协作权限（内 ID）**：每个案卷根目录自动生成一份不可变的 **`_案件标识.md`**（含唯一 `portableCaseId` + 256 位随机 `caseShareKey`），随坚果云物理同步；**谁的电脑里有这个文件夹，谁就能凭“自己的个人 Key + 文件夹里的 `caseShareKey`”自动同步该案云端日志与待办**，彻底省去逐案去数据库手工配置 11 条 SQL 权限。
4. **防丢防覆盖（底座复用）**：直接复用 v0.156 已落地的 `apps/collab-server`（PostgreSQL 事务、全局递增 `seq`、幂等回执、乐观锁 `expectedRevision`、3 方冲突对照、本机 2 秒草稿、加密备份与单条恢复）。

```mermaid
flowchart LR
  A["坚果云物理文件夹<br/>如：'【民事】张三诉李四买卖纠纷'"] -->|"外标记自动识别类别"| B["本机工作台 3090"]
  A -->|"内文件 _案件标识.md<br/>(portableCaseId + caseShareKey)"| B
  B -->|"工作台反向移出 / 改分类<br/>二次确认后自动重命名文件夹"| A
  U["本机私有 remote.json (0600)<br/>个人 Bearer Token"] --> B
  B -->|"HTTPS: Bearer Token<br/>+ X-Case-Share-Key"| C["阿里云 collab-server<br/>+ PostgreSQL"]
  C -->|"1. 验个人 Key → 认出 memberUuid<br/>2. 验 caseShareKey 哈希 → 认出有权案件<br/>3. 追加版本 / seq 增量同步"| C
  C -->|"每 15 秒增量拉取"| D["同事电脑 B / 本人另一台电脑"]
```

---

## 1. 背景、目标与非目标

### 1.1 为什么要在 v0.156 之上补充本 Spec？

v0.156 已完成阿里云协作的强一致性内核（1185/1185 全测通过），但存在两个明显的产品落地偏差：

1. **授权模型过重**：v0.156 采用“大所防火墙”式的 `resource_grants` 白名单，同一工作区内的同事即使已经通过坚果云共享了同一个案卷文件夹，仍需在数据库里为每案每人手工插入最多 11 条授权记录，且目前没有管理 API 或 UI。
2. **案件发现仍依赖扫描猜测**：现有增量扫描依赖 AI 判定文件夹是否为案件，易误扫、耗模型费；移出平台（`caseDismissalService.ts`）虽已写 `_案件元数据.json` (`excluded: true`) 与 `_并非案件项目.md`，但**没有消除文件夹名上的类型标记**，导致人与机器仍难以一眼区分。

此外，v0.156 尚缺桌面端「填写服务器地址 + 粘贴个人 Key」的设置页面与轻量成员/Token 管理接口。

### 1.2 与 `ALIYUN_TEAM_COLLAB_SPEC.md` (v1.4) 的关系（留什么、改什么）

| 能力域 | v0.156 / Spec v1.4 现状 | 本 Spec 处置 |
| :--- | :--- | :--- |
| 事务、全局 `seq`、`workspace_heads` 锁 | 已落地 | **完整保留** |
| 不可变 `work_log_versions`、`collab_events`、tombstone | 已落地 | **完整保留** |
| 幂等 `operationId`、回执、回查、`processing` 恢复 | 已落地 | **完整保留** |
| `expectedRevision` 乐观锁与三方冲突对照 UI | 已落地 | **完整保留** |
| 本机 2 秒草稿、客户版导出、加密备份、单条恢复 | 已落地 | **完整保留** |
| 成员永久 `member_uuid` + 多把 `member_tokens`（存哈希） | 已落地 | **完整保留，并补设置 UI 与管理 CLI/API** |
| 逐案 11 项手工 `resource_grants` SQL 白名单 | 已落地（无 UI） | **新增 `folder_capability` 作为团队协作默认模式**（保留 `grant_list` 兼容旧测试与特殊隔离案） |
| 案卷发现与身份标识 | AI 扫描 + `_案件元数据.json`（8 位 `case_xxxxxxxx`） | **升级为“5 类文件夹名外标记 + `_案件标识.md` 内 ID 与 256 位随机协作码”** |
| 工作台移出 / 改分类反向联动文件夹 | 仅写内部标记文件，不改文件夹名 | **新增安全受控的物理文件夹自动重命名（消除/替换标记）** |

### 1.3 目标与非目标

**目标**

- [G1] 通过 `【民事】【刑事】【法顾】【专项】【破产】` 5 个规范标记实现 100% 确定性案件发现与分类（零 AI 误判、零模型费）。
- [G2] 案件文件夹内生成唯一且不可变的 `_案件标识.md`，实现改名不断链、复制防撞号、坚果云共享即协作。
- [G3] 在工作台执行反向修订（移出平台 / 清除标记 / 修改分类）时，经二次确认后自动消除或替换物理文件夹名中的对应标记，并保证跨机安全同步与失败回滚。
- [G4] 同一用户的多台电脑（办公室/家里）只要坚果云同步了文件夹（含个人私密案），凭个人 Key 自动同步云端日志；未共享给同事的文件夹，同事绝对无法访问。
- [G5] 补齐桌面端「云端协作配置」设置页与管理员发号工具，不再依赖手写 `remote.json` 或手写 SQL。

**非目标**

- 不将案卷原件（PDF/DOCX/证据）、单人主 SQLite、OCR 缓存、`.dsh-runtime` 或个人凭据上传至阿里云。
- 不自动重命名坚果云**顶层同步根**，也不批量强行重命名所有存量老案卷文件夹。
- 本期不开放公网自主注册、不引入多租户 SaaS、不改变金助理停用策略与 PRO 4000 OCR 约束。
- 不改变「结案 ≠ 归档」语义（v0.89 结案仅写状态，**结案不消除类型标记**，见 §4.1）。

---

## 2. 文件夹命名标记规则（外标记）

### 2.1 五类规范标记与业务分类映射

| 规范标记（写入标准） | 业务含义 | 映射 `CaseBusinessCategory` | 默认扫描/看板文案 | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| `【民事】` | 民事 / 行政诉讼与仲裁案件 | `civil` | 民事案件 | 与现有 `civil` 口径一致（含行政） |
| `【刑事】` | 刑事辩护 / 控告案件 | `criminal` | 刑事案件 | 与现有 `criminal` 口径一致 |
| `【法顾】` | 常年法律顾问总包/容器 | `retainer` | 常年顾问案件 | 含年度/月度常顾容器 |
| `【专项】` | 专项非诉讼法律服务案件 | `non_litigation` | 专项非诉讼法律服务案件 | 尽调、并购、合规专项等 |
| `【破产】` | 破产管理人 / 重整 / 清算案件 | **`bankruptcy`（推荐新增第 5 类）** | 破产案件 | 详见下方说明 |

> **关于 `【破产】` 的枚举变更方案（推荐方案 A）**：
> - **方案 A（推荐）**：在 `packages/shared/src/types.ts` 将 `CaseBusinessCategory` 扩展为 `'civil' | 'criminal' | 'retainer' | 'non_litigation' | 'bankruptcy'`，同步补充 `CASE_BUSINESS_CATEGORY_LABELS.bankruptcy = '破产案件'`、`db.ts` 的 `parseBusinessCategory`、`casePortableMetadata.ts` 的 `BUSINESS_CATEGORIES`、`localCaseScanner.ts`、首页四类统计卡片（升级为五类）及导入/手动登记弹窗；金助理映射暂按旧 4 类回退至 `non_litigation`（金助理当前默认停用）。
> - **方案 B（最小改动备选）**：暂不改枚举，`【破产】` 落入 `businessCategory = 'non_litigation'`，另存 `folderTag = 'bankruptcy'`。缺点是无法在看板单独按“破产”统计与筛选，且与用户 5 类并列的直觉不符。
> - **本 Spec 默认按方案 A 设计，并列入 §9 待拍板项确认。**

### 2.2 精确解析、匹配与清洗算法（纯函数 `packages/shared/src/caseFolderTag.ts`）

所有匹配与改名运算前，**强制先执行 `.normalize('NFC')`**（红线 N8）。只检查 `path.basename(absPath)`（**严禁匹配父目录名**，避免把容器下所有子目录误判为案件）。

1. **正则定义（严格全角方头括号）**
   - 规范标记集合：`CANONICAL_FOLDER_TAGS = ['【民事】', '【刑事】', '【法顾】', '【专项】', '【破产】']`
   - 匹配正则：`/(【(?:民事|刑事|法顾|专项|破产)】)/gu`
   - **默认不匹配**半角 `[民事]`、无括号 `民事` 或括号内带空格 `【 民事 】`，避免把普通材料文件夹（如 `民事起诉状`、`[刑事参考]`、`破产法司法解释`）误判为案件。是否放宽半角括号列入 §9 待拍板项。
2. **位置规则**
   - 只要上述任一标记**出现在文件夹 basename 的任意位置**（开头、中间、结尾），即命中。
   - 示例：
     - `【民事】张三诉李四买卖合同纠纷` → 命中 `civil`
     - `(2026)粤0304民初123号【民事】张三诉李四` → 命中 `civil`
     - `某某公司常年法律顾问【法顾】` → 命中 `retainer`
3. **重复与冲突处理**
   - **同标记重复**（如 `【民事】张三案【民事】`）：去重认定为单一类别 `civil`；反向消除时**全部移除**。
   - **多不同标记并存**（如 `【民事】【刑事】张三案`）：返回 `status: 'tag_conflict'`，**严禁系统静默猜其中一个**；在扫描候选列表高亮提示“存在多个类型标记”，由律师人工选定唯一分类（选定后可同步规范化文件夹名，只保留所选标记）。
4. **剔除标记后的残留分隔符清洗规则（`stripCaseFolderTags`）**
   - 移除所有命中的 `【民事|刑事|法顾|专项|破产】` 子串。
   - 仅清理**紧邻被删标记处**多余的连续分隔符（空格、全角空格、`-`、`–`、`—`、`_`、`·`）：
     - `【民事】张三诉李四` → `张三诉李四`
     - `【民事】 张三诉李四` → `张三诉李四`
     - `【民事】-张三诉李四` / `【民事】_张三诉李四` → `张三诉李四`
     - `张三诉李四【民事】` / `张三诉李四_【民事】` → `张三诉李四`
     - `2026 【民事】 张三诉李四` → `2026 张三诉李四`（多个空格折叠为单个空格）
     - `【民事】【刑事】张三诉李四` → `张三诉李四`
   - 对结果执行 `.trim()` 并剔除尾部孤立的 `.` 与空格（兼容 Windows 目录约束）。
   - **空名拦截**：若清洗后字符串为空、`'.'` 或 `'..'`（例如文件夹原本就叫 `【民事】`），返回 `ok: false, reason: 'EMPTY_AFTER_STRIP'`，**禁止重命名**，提示用户输入新的文件夹名称。
5. **替换标记规则（`replaceCaseFolderTag`）**
   - 改分类时（例如 `civil` → `criminal`）：
     - 若原名中已有 1 个（或多个）标记：在**首个标记出现的位置**写入新规范标记，其余旧标记按第 4 步清除。
     - 若原名中**没有**任何标记（如存量老案卷）：在 basename 开头插入 `<新规范标记>`（不强加分隔符，如 `【刑事】张三案`；用户也可在预览框手工微调）。

### 2.3 与「合同审查归属常年顾问（`retainer`）」硬规则的冲突处理

根据 `AGENTS.md` 与 `apps/server/src/businessCategoryRules.ts` 的强制纪律：合同审查/合同审核/合同审阅/修订/修改一律属于常年顾问（`retainer`），严禁计入非诉专项（`non_litigation`）。

- 当文件夹名命中 **`【专项】`** 且 `isContractReviewMatter([folderName])` 为真，同时不命中诉讼/仲裁/纠纷等争议词时：
  - **严禁静默计入 `non_litigation`**，也**严禁未经确认擅自修改用户的物理文件夹名**。
  - 在扫描/登记提示中标为 `category_rule_conflict`，给出明确二选一：
    1. 按律所规则归为 `retainer`（常年顾问），并提示是否同步把文件夹名 `【专项】` 改为 `【法顾】`；
    2. 如确属独立非诉专项（非日常合同审查），由律师勾选「人工确认按常规专项处理」或改为不带合同审查字样的专项名称。
- 若文件夹本身只是普通单份合同审查子目录且**未打任何 5 类标记**：继续沿用现有 `isStandaloneContractReviewMatter` 规则，不作为独立案件登记。

### 2.4 扫描发现优先级与存量兼容规则

扫描器（`incrementalCaseScanner.ts`、`portableIndexService.ts`、新建纯规则快速扫描入口 `tagCaseScanner`）统一按以下优先级判定目录：

1. **硬跳过（直接忽略）**：
   - `isScanRootExcluded(dir)` / `isCaseUnderExcludedSyncRoot(dir)`（已排除的同步根）
   - `isUnarchivedFolderPath(dir)`（暂未归档收件目录）
   - 系统/噪音目录：`.*`、`node_modules`、`*.app`、`.litigation_index`、`.intake_staging`、`__pycache__`
   - 符号链接目录（`entry.isSymbolicLink()`，防循环）
2. **显式排除标记优先**：
   - 若存在 `_并非案件项目.md` 或 `_案件元数据.json` 中 `excluded === true`：
     - **即使文件夹名仍残留标记（例如旧机/顶层根未能改名），扫描也必须跳过**；
     - 仅在同时出现“人工重新勾选登记”或“从排除清单恢复”时按现有 v0.112 规则覆盖清除。
     - 若发现「文件夹名仍有 5 类标记 + 文件内 `excluded === true`」的不一致状态（多半因顶层同步根无法改名或之前改名失败），在同步诊断面板标记为 `tag_exclusion_mismatch` 提示人工核对。
3. **规则 A — 外标记确定性命中（新标准）**：
   - `basename` 命中 5 类标记之一（无冲突）→ **直接认定为正式案件**，类别由标记决定，不调用 AI。
   - **默认不再深入其子目录**，除非子目录自身也显式带有 5 类标记（见第 5 条）。
4. **规则 B — 存量内标识兼容（免改名）**：
   - `basename` **未带** 5 类标记，但根目录存在合法的 **`_案件标识.md`** 或 **`_案件元数据.json`**（且 `excluded !== true`）→ 依然自动认领为案件（兼容数百个历史存量老案卷与坚果云顶层同步根，无需挨个重命名）。
5. **嵌套带标记子目录（`nested_tagged_case`）**：
   - 示例：父目录为 `【法顾】某集团常年法律顾问`，其子目录为 `【民事】某集团诉乙公司合同纠纷`。
   - **处理策略**：子目录被显式打了标记，说明律师大概率有意将其视作独立子案；**不得静默吞掉，也不得无提示自动平铺混入**。扫描结果标为 `nested_tagged_case` 并附 `parentCaseName`，在候选确认界面由律师一键确认「作为独立案件登记」或「忽略（仅为母案子目录）」。
6. **无标记且无内标识目录**：
   - 保留现有 AI 扫描作为**可选手动兜底**（仅用户主动点击「AI 扫描老目录」时运行），定时增量扫描可切换为“仅按标记与内标识快速扫（零 AI 费用、毫秒级完成）”。

### 2.5 新建案件默认命名规则

- 在工作台「新建案件」向导中创建新案时，自动在目录名前置对应规范标记（如选民事则生成 `【民事】<sanitizedCaseName>`；如用户输入的案名已包含对应标记则不重复添加）。
- 若用户输入案名中含**另一种**标记，弹窗提示以哪个为准，避免出现 `【民事】【刑事】...`。

---

## 3. 案件唯一标识文件（内 ID：`_案件标识.md`）

### 3.1 文件位置、格式与字段 Schema

- **文件名**：`_案件标识.md`（固定置于案卷根目录，与现有 `_案件元数据.json` 同级）。
- **编码与换行**：UTF-8（无 BOM）、NFC 规范化、LF 换行。
- **序列化**：复用 `nutstoreGuard.ts` 中的 `writeMarkdownFrontmatter` / `parseMarkdownFrontmatter`，写入必须走「隐藏 `.tmp` → `fsync` → 原子发布（首次创建优先 `atomicPublishImmutableFile` 防并发覆写）」。
- **内容模板**：

```markdown
---
schemaVersion: 1
markerType: "litigation_case_identity"
portableCaseId: "case_8046cd62"
caseShareKey: "<43位 base64url 随机字符串，由 crypto.randomBytes(32) 生成>"
keyVersion: 1
initialCategory: "civil"
createdAt: "2026-12-24T13:56:00.000Z"
---

# 案件唯一标识（请勿删除或复制到其他案件）

本文件由连越律师工作台自动生成，用于在多台电脑和团队成员之间识别同一案件，并控制云端日志与待办的协作权限。

- 请勿手工修改上方 `portableCaseId` 或 `caseShareKey`。
- 请勿将本文件夹直接复制粘贴用于新建其他案件；若已复制，工作台会自动拦截并提示为新文件夹重新分配独立 ID。
- 本文件不包含任何个人密码、API Key、个人云端令牌或本机绝对路径。
- 如需将本目录移出案件管理，请在工作台执行「移出平台」或「清除类型标记」，系统会同步消除文件夹名上的类型标签。
```

**字段说明**：

| 字段 | 类型与约束 | 可变性 | 用途 |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | 正整数（当前 `1`） | 仅格式升级 | 向后兼容解析 |
| `markerType` | 固定 `"litigation_case_identity"` | 不可变 | 区分其他 `.md`（如 `_并非案件项目.md`、`_案件摘要.md`） |
| `portableCaseId` | `/^case_[a-f0-9]{8}$/`（兼容存量）或新案 `case_<12-16位hex>`（推荐沿用既有规则或扩展 `isPortableCaseId`） | **终生不可变** | 跨机/改名/跨端识别同一案件的唯一业务 ID |
| `caseShareKey` | 43 字符 base64url（≥256 位熵，`crypto.randomBytes(32)`） | **仅管理员/持有人主动“重置协作码”时轮换** | 证明“此电脑真实持有该案卷文件夹”的云端能力凭证 |
| `keyVersion` | 正整数，初值 `1` | 每次轮换 `+1` | 配合服务端判定旧密钥已失效 |
| `initialCategory` | `'civil' \| 'criminal' \| 'retainer' \| 'non_litigation' \| 'bankruptcy'` | 仅建档时记录 | 仅作审计参考；当前有效分类以文件夹标记 + `_案件元数据.json` 为准 |
| `createdAt` | ISO-8601 UTC 字符串 | 不可变 | 冲突诊断参考 |

> **关键兼容点**：检查现有 `apps/server/src/casePortableMetadata.ts` 第 48 行：`isPortableCaseId` 目前写死 `/^case_[a-f0-9]{8}$/`。若继续沿用 `case_<8位hex>` 可零破坏兼容全量旧测试与工具；因为防猜测的安全性已由 256 位 `caseShareKey` 承担（`portableCaseId` 本身不是秘密，只是主键）。**本 Spec 推荐继续沿用 `case_<8位hex>` 作为 `portableCaseId` 格式**（也可允许更长 `case_[a-f0-9]{8,32}`，兼容未来扩展），避免无谓破坏存量校验。

### 3.2 与现有 `_案件元数据.json` 的职责分工（零双写漂移）

| 文件 | 存什么 | 修改频率 | 约束 |
| :--- | :--- | :--- | :--- |
| **`_案件标识.md`** | `portableCaseId`、`caseShareKey`、`keyVersion`、`initialCategory`、`createdAt` | **极低**（建案生成一次，几乎永不修改） | **身份与云端协作能力码唯一权威源**；严禁存案名、当事人、绝对路径或个人 Token |
| **`_案件元数据.json`** | `caseId`（必须等于 `portableCaseId`）、`caseName`、`caseNumber`、`court`、`businessCategory`、`workStatus`、`excluded`、当事人等 | 中等（随资料修订更新） | **严禁写入 `caseShareKey`**（减少密钥扩散面，避免高频编辑资料导致坚果云冲突） |
| **`_并非案件项目.md`** | 人工移出原因与时间说明 | 仅移出/恢复时 | 保持与 v0.111 一致 |

**读取顺序与防错**：
- 同时存在两个文件且 `portableCaseId !== _案件元数据.json.caseId`：**Fail-Closed**，停止云端同步并上报 `identity_mismatch`，禁止自动覆盖任一方。
- 仅存在 `_案件标识.md`：以 `_案件标识.md` 为准登记，并按需补写 `_案件元数据.json`。
- 仅存在 `_案件元数据.json`（存量老案卷）：复用其现有 `caseId` 作为 `portableCaseId`，**首次启用云端同步或用户点击「补建案件标识」时**生成 `_案件标识.md` 并写入新 256 位 `caseShareKey`（**绝不更换已有 `portableCaseId`**）。
- **解析隔离**：必须把 `'_案件标识.md'` 加入 `apps/server/src/caseProfileExtractor.ts` 的 `SKIP_FILE_NAMES` 与文档扫描排除列表，防止误入证据列表或被送去做 OCR / AI 资料抽取。

### 3.3 坚果云防冲突与噪音保护（冲突副本处理）

若两台电脑**断网同时**为同一个尚无 `_案件标识.md` 的老案卷各自生成了标识文件，坚果云会产生冲突副本（如 `_案件标识 (冲突副本).md`）：

1. 普通文档扫描/OCR 必须继续通过 `nutstoreGuard.isIgnoredSyncNoiseFile` 忽略冲突副本。
2. **专用身份检查器**需显式检测案卷根目录下匹配 `_案件标识*冲突副本*.md` / `conflicted copy` 的文件：
   - **严禁静默删除冲突副本**；
   - 将该案标为 `sync_paused: identity_conflict_copy`，暂停云端同步；
   - 在 UI 弹窗展示两个版本的 `portableCaseId`、`createdAt` 及（只读联查云端后）哪一个已在云端有历史日志记录，让律师选定保留一个、将另一个安全归档重命名为 `_冲突备份_案件标识_<时间戳>.bak`（需二次确认）。

### 3.4 复制文件夹当模板导致的“重复 ID”防呆状态机

这是实务中最高频的人为误操作：律师把老案卷整个复制粘贴改名当新案子，连带把 `_案件标识.md`（和 `_案件元数据.json`）一起复制了。

```mermaid
stateDiagram-v2
  [*] --> Normal: 扫描发现目录
  Normal --> DuplicatePaused: 发现另一路径持有相同 portableCaseId 或相同 caseShareKey
  DuplicatePaused --> Reissued: 律师选择「这是新案子，重新生成独立 ID 与协作码」
  DuplicatePaused --> Relocated: 律师选择「这是原案改名/移动，重绑到此路径」
  Reissued --> Normal: 仅更新新文件夹的 _案件标识.md 与 _案件元数据.json，原案不动
  Relocated --> Normal: 确认旧路径已不存在或忽略旧副本，更新 cases.root_path
```

规则：
- 发现重复时，**两个路径一律暂停云端同步**（标 `duplicate_identity`），绝不自动合并、绝不静默覆盖任何文件。
- 界面同时列出两个路径、修改时间、子文件数、各自云端状态（只读）。
- 选择「为新文件夹重新分配独立 ID」时：必须先让律师明确选中哪一个是“复制出来的新文件夹”，二次确认后生成新 `portableCaseId` + 新 `caseShareKey`（`keyVersion = 1`），并清理新文件夹内的旧 `_案件元数据.json` 中 `caseId` 为新值（保留其他可按需编辑字段或提示核对当事人/案号）。
- 选择「这是原案改名/移动」时：若旧路径仍在磁盘且可访问，要求先明确旧路径处理方式（不能在两份活目录并存时直接改绑而忽略另一份）。

### 3.5 与坚果云 8 条红线（N1–N8）逐条核对

| 红线 | 本方案合规说明 |
| :--- | :--- |
| N1 禁 SQLite 入坚果云 | 满足；本机 SQLite（含新增 `folder_rename_journal`）仍在非同步目录 |
| N2 禁个人凭据入坚果云 | **特别说明**：个人 Bearer Token（`clb_...`）、API Key、微信/金助理凭据**严禁入坚果云**，仅存本机 `~/.litigation-harness/team-collab/remote.json` (`0600`)。`caseShareKey` **不是个人身份凭据**，而是专为坚果云同步文件夹设计的能力码（Capability Secret）；即便某份 `caseShareKey` 意外泄露，没有有效在职成员的个人 Bearer Token 也**完全无法访问服务器** |
| N3 禁进程锁入坚果云 | 满足 |
| N4 Append-Only / 不覆盖他人 | `_案件标识.md` 建案后几乎永不改写；首次创建走排他硬链接 `atomicPublishImmutableFile`；仅主动重置协作码或修复冲突时经二次确认原子替换 |
| N5 原子写 + 噪音/冲突副本免疫 | 满足；且对 `_案件标识.md` 冲突副本做显式暂停与人工选择 |
| N6 禁绝对路径 | `_案件标识.md` 与 `_案件元数据.json` 均严禁包含任何本机绝对路径 |
| N7 离线 Fail-Closed | 坚果云未挂载/文件夹暂不可达时，**绝不删案、绝不因“暂读不到 `_案件标识.md`”而清除本地缓存**，标 `degraded / folder_unavailable` 只读展示 |
| N8 NFC 统一 + 禁缓存入坚果云 | 所有标记解析、重命名、路径比对强制 `.normalize('NFC')` |

---

## 4. 双向联动与反向修订机制（工作台改 → 文件夹自动改名）

### 4.1 场景矩阵

| 工作台操作 | 物理文件夹名变化 | `_案件标识.md` | `_案件元数据.json` | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| **A. 移出平台 / 并非案件项目**（单案或批量） | **消除全部 5 类类型标记**（如 `【民事】资料包` → `资料包`） | 保留原文件（防误删可追溯） | 先写入 `excluded: true` + 写 `_并非案件项目.md` | 默认勾选「同时消除文件夹名上的类型标记」；若为顶层同步根则自动降级为仅写内部标记并提示原因 |
| **B. 仅清除类型标记（不移出）** | 消除全部 5 类标记 | 保留 | 不写 `excluded` | 仅在用户主动点「移除文件夹类型标记」时触发；提示后续仅靠内标识维持识别或彻底移出 |
| **C. 修改业务分类**（如 `民事` → `刑事`） | **替换标记**（`【民事】张三案` → `【刑事】张三案`） | 保留（`portableCaseId` 与 `caseShareKey` 不变！） | 更新 `businessCategory` | 历史日志/待办/云端同步不断链；支持关闭开关「不同步修改文件夹名」但默认开启 |
| **D. 从排除清单恢复登记** | 取消/可选补回目标分类标记（如 `资料包` → `【民事】资料包`） | 保留 | 清除 `excluded` 并删 `_并非案件项目.md` | 二次确认弹窗展示改名预览 |
| **E. 做结案处理（`pending_archive`）** | **不改文件夹名、不消除标记** | 保留 | 仅写 `workStatus: 'pending_archive'` | 严格遵循 v0.89 结案与归档分离口径；结案案件仍属于案件 |
| **F. 仅修改案件名称（`caseName`）** | **默认不改文件夹名** | 保留 | 更新 `caseName` | 避免日常补录全称导致坚果云大目录频繁重命名 |

### 4.2 反向改名安全闸门与原子执行顺序

所有会触发 `fs.rename` 的操作，**必须**通过统一的 `renameCaseFolderSafely()` 执行，逐项过关：

1. **禁止重命名顶层同步根**
   - 调用 `isInsideNutstoreSyncRoot(rootPath)` 与 `discoverNutstoreSyncRoots()` 校验；若 `canonicalPath(rootPath)` 等于任一同步根或本机存储根本身 → **硬阻断物理改名**，返回 `reason: 'IS_SYNC_ROOT'`（对于移出场景，允许退化为“仅写 `_案件元数据.json excluded` + `_并非案件项目.md`”，并在 UI 显著提示“该目录为坚果云顶层同步根，未修改文件夹名”）。
2. **禁止修改父路径**
   - 仅操作 `path.basename(rootPath)`，校验 `path.dirname(nextPath) === path.dirname(rootPath)`。
3. **目标名合法性校验**
   - 执行 NFC 规范化、清理残留分隔符；
   - 非空、不为 `.` 或 `..`；
   - 不含 `<>:"/\|?*\x00-\x1F`、不以空格或 `.` 结尾（兼容 Windows）；
   - UTF-8 字节长度 / 字符长度符合目标平台限制（参考 `sanitizeSegment` 约束，不超过 200 字符且保持跨平台安全）。
4. **目标冲突检查（Fail-Closed）**
   - 若 `nextPath` 与 `rootPath` 不同且 `fs.existsSync(nextPath)`（macOS 大小写不敏感文件系统须按真实目录项名比对）→ 返回 **`409 FOLDER_NAME_CONFLICT`**，绝不覆盖、绝不合并，提示律师先处理同名目录。
5. **强制二次确认预览（遵守 `AGENTS.md` 删除/破坏性操作红线）**
   - UI 必须明确展示：**「原文件夹名 → 新文件夹名」**、影响范围（仅改目录名，不删任何文件）、关联操作（移出平台 / 改分类）。
   - 若经由 AI Agent 工具发起，必须经过 `agentApprovals` 审批闸门且参数绑定精确的 `oldBasename` 与 `newBasename`。
6. **执行顺序与回滚日志（`folder_rename_journal`）**
   - **移出平台（场景 A）的严格顺序**：
     1. `closeCaseRuntime(caseId)` 与 `closeCaseWatcher(caseId)`（释放句柄，防止占用报错）；
     2. 备份现有 `_案件元数据.json` 与 `_并非案件项目.md` 内容；
     3. **先写入** `excluded: true` 与 `_并非案件项目.md`（保证另一台电脑即使在同步瞬间看到重命名目录，也知道它已被排除！）；
     4. 写入 `folder_rename_journal`（`state: 'prepared'`, `oldPath`, `newPath`, `operationId`）；
     5. 执行 `fs.renameSync(oldPath, newPath)`（**如遇 `EBUSY`/`EPERM`/`EACCES`，立即回滚第 3 步并报错取消，绝不制造半成功状态！**）；
     6. 在 SQLite 事务内更新 `case_dismissals`（记录新路径 `newPath`）、保留日志并标记历史、删除 `cases` 行、更新 `folder_rename_journal` 为 `'committed'`；
     7. 若第 6 步 DB 事务失败，立即反向 `fs.renameSync(newPath, oldPath)` 并恢复第 2 步备份文件、将 journal 标为 `'rolled_back'`；若连反向 rename 都失败，标为 `'needs_recovery'` 并在设置页置顶告警，绝不静默丢记录。
   - **改分类（场景 C）的严格顺序**：
     1. 先关闭 `caseWatcher`；
     2. 写入 `folder_rename_journal`（`state: 'prepared'`）；
     3. 写入 `_案件元数据.json`（新 `businessCategory`）；
     4. 执行 `fs.renameSync(oldPath, newPath)`；
     5. SQLite 事务更新 `cases.root_path = newPath` + `profile_json` + journal `'committed'`；
     6. 重新启动 `watchCaseDirectory(caseId, newPath)`；
     7. 若 DB 失败，反向改名并恢复旧元数据（`portableCaseId` 全程不变！）。
   - **批量移出（`bulkDismissCases`）**：逐案预检并展示完整预览表（可单独取消某案或识别出哪些是顶层同步根）；单个目录被文件锁占用时，明确报告失败条目并保持该案原状，不谎报全部成功。

### 4.3 跨机坚果云同步传播行为

- **场景 A（移出）在电脑 B 上的表现**：
  - 电脑 B 收到新路径 `资料包`（无类型标记），里面带有 `_案件元数据.json` (`excluded: true`) 与 `_并非案件项目.md`。
  - 电脑 B 扫描/对账时发现：旧路径消失 + 同一 `portableCaseId` 出现在 `资料包` 且 `excluded === true` → 自动将本机对应登记隐藏/标记排除，绝不把它当新案登记。
- **场景 C（改分类）在电脑 B 上的表现**：
  - 电脑 B 收到新路径 `【刑事】张三案`，里面仍有**相同的 `_案件标识.md`（相同 `portableCaseId`）**。
  - 电脑 B 扫描/对账时：**严禁**把旧路径删掉再把新路径建为新案！必须通过 `portableCaseId` 命中已有绑定，执行 **`updateCaseRootPath` 重定位**并同步新分类 `criminal`，本机文档索引的 `rel_path`、会话历史、草稿全部无缝保留。
  - 云端 `case_bindings` 同步更新 `case_name` / `business_category` 快照（可选轻量更新，不改 `portableCaseId` 或 `caseShareKey`）。

---

## 5. 身份鉴权与基于文件夹的云端能力凭证协作模型

### 5.1 认人：成员名册与多电脑个人 Key

完全沿用 v0.156 已建成的 `members` 与 `member_tokens` 表：

- 每位同事拥有永久 `member_uuid`（改名、换电脑、换目录不变）。
- 管理员给每位同事签发一个或多个高强度随机 Bearer Token（形如 `clb_<43位base64url>`）：
  - 办公室电脑和家里电脑可各领一把（**推荐**，丢失一台只需单独吊销该台 Token）；
  - 也支持同一人两台电脑用同一把（安全面略差，但可行）。
- 中央只存 `SHA-256(token)` 哈希，明文 Token 仅在签发时展示一次。
- 本机存放在 `~/.litigation-harness/team-collab/remote.json`（权限 `0600`，由 `nutstoreGuard.isInsideNutstoreSyncRoot` 硬阻断进入坚果云，绝不进 `localStorage`）。

### 5.2 认案与授权：新增 `folder_capability` 模式

在中央 `case_bindings` 表新增字段 `access_mode`（`'grant_list' | 'folder_capability'`，新建通过文件夹注册的案件默认 `'folder_capability'`；保留 `'grant_list'` 以兼容 v0.156 现有 28 项测试与特殊严格隔离场景）。

- **服务端存储**：`case_bindings` 只保存 `share_key_hash = SHA-256(caseShareKey)` 与 `key_version`，**不存明文 `caseShareKey`**。
- **校验逻辑**：每次针对具体案件的请求，本机 3090 后端从 `<caseRoot>/_案件标识.md` 读取 `caseShareKey`，通过 HTTPS 请求头 `X-Case-Share-Key` 发送（**严禁放在 URL query 中，严禁写入日志**）。服务端用 `crypto.timingSafeEqual` 比对 `SHA-256(headerValue)` 与库中 `share_key_hash`：
  - **两道关同时通过才放行**：`有效个人 Bearer Token（认出活跃成员）` **AND** `有效 X-Case-Share-Key（证明持有该案卷文件夹）`。
  - **若 `portableCaseId` 尚未在云端登记**：由首个持有有效个人 Token（`lawyer`/`assistant`/`admin`）且主动发起同步/注册的成员调用 `POST /v1/workspaces/:workspaceId/cases/register-by-folder` 完成首次登记，锁定 `share_key_hash` 与 `key_version = 1`。
  - **若 `portableCaseId` 已被他人抢先登记且 `shareKey` 不匹配**：返回 `403 CASE_KEY_MISMATCH`（同时提示用户检查是否撞号或未同步最新 `_案件标识.md`）。

### 5.3 动作级权限矩阵（`folder_capability` 默认策略）

在 `workspaces` 表增加可选策略列 `capability_edit_policy`（`'author_only' | 'all_case_holders'`，默认 **`author_only`**）：

| 动作 | `lawyer` / `assistant`（持有有效 `caseShareKey`） | `read_only`（持有有效 `caseShareKey`） | 不持有该文件夹 `caseShareKey` 的同工作区成员 |
| :--- | :---: | :---: | :---: |
| `read`（看日志/待办） | ✅ | ✅ | ❌（403/404，不泄露存在性） |
| `append`（新增日志/评论/建待办） | ✅ | ❌ | ❌ |
| `assign`（待办完成/改派/延期） | ✅ | ❌ | ❌ |
| `history` / `view_deleted` | ✅ | ✅ | ❌ |
| `client_export` / `log_backup` | ✅ | ✅ | ❌ |
| `edit`（修改日志） | 本人 ✅；他人视 `capability_edit_policy`（默认 ❌） | ❌ | ❌ |
| `delete` / `restore`（删改恢复，必走二次确认） | 本人 ✅；他人默认 ❌（可由工作区 `admin` 在离职交接时显式授权接管） | ❌ | ❌ |

> 仍保留 v0.156 全部铁律：删除/恢复必经 `action_confirmations` 一次性确认、并发编辑必验 `expectedRevision`、待办必验 `baseStatusEventId`、不存强制覆盖旁路。

### 5.4 单人多电脑同步（含个人私密案件）

- **场景**：律师居君有办公室 Mac 与家里 Mac，两台电脑都用居君的个人 Key（绑定同一个 `member_uuid`），坚果云同步了全部案卷（包括未共享给同事的私密案）。
- **效果**：
  - 两台电脑都能读到私密案里的 `_案件标识.md` → **个人私密案的云端日志、待办、版本历史在自己两台电脑之间自动实时同步**（比 v0.156 方案省去了把私密案另建授权的麻烦）。
  - 同事 B 的坚果云里没有这个私密案文件夹 → 拿不到该案 `caseShareKey` → **哪怕同事 B 用同一套阿里云服务、甚至猜到 `case_xxxxxxxx`，也绝不可能读到半个字**。

### 5.5 人员离职收权 & 单案踢人轮换密钥

1. **同事离职（全局立即断权）**：管理员将该成员 `members.status` 设为 `'left'` 或吊销其全部 `member_tokens` → 即使其电脑硬盘上仍残留所有案卷 `_案件标识.md`，所有云端请求立即 `401 UNAUTHORIZED` 拒绝。
2. **单案踢出某位同事（不影响其他案件）**：
   - 步骤 1：在坚果云中将该同事移出该案卷共享文件夹；
   - 步骤 2：在工作台单案页点击「重置本案云端协作码」（二次确认，绑定当前 `keyVersion`）；
   - 步骤 3：中央校验调用者当前有效 `caseShareKey` → 更新 `share_key_hash` 为新哈希、`key_version += 1`（**`portableCaseId` 不变，历史不断链**）→ 本机原子更新 `_案件标识.md`；
   - 步骤 4：坚果云自动把新版 `_案件标识.md` 同步给保留的同事（保留同事下次请求若遇 `409 CASE_KEY_VERSION_OUTDATED` 自动重读磁盘 `_案件标识.md` 并提示等待坚果云同步完成）；被踢同事手里的旧码立即 `403 CASE_KEY_REVOKED`。

> **安全边界诚实说明**：若被踢同事在移出坚果云之前曾把 `_案件标识.md` 备份到外部 U 盘，重置协作码可以立即切断其旧文件；在“移出坚果云”前，无法阻止其读取原本就有权看到的存量内容。

### 5.6 无物理文件夹的「未委托事项 / 团队日常待办」

对于 `portableCaseId === null` 的未委托事项 / 日常团队杂活待办，因无具体案卷文件夹可放 `_案件标识.md`：

- 在 `workspaces` 增加开关 `unassigned_access_mode`（默认 **`'active_workspace_members'`**，备选 `'grant_list'`）。
- 默认情况下，同一工作区内所有有效成员（`admin`/`lawyer`/`assistant` 可读写，`read_only` 只读）可共享团队日常待办；**仍禁止将个人未明确勾选共享的“每日整批原文”上传至中央**（延续 v0.156 `remoteDailyService.ts` 原则）。

### 5.7 增量同步协议优化（`POST /sync/pull` + 按案增量）

由于 `folder_capability` 下授权集合由客户端持有的案卷文件夹决定，避免把 500 个案子的密钥拼进 GET URL，新增：

- `POST /v1/workspaces/:workspaceId/sync/pull`
  - 请求体：`{ cursor, limit, caseProofs: [{ portableCaseId, shareKey }] }`（仅 HTTPS；服务端**严禁打印请求体日志**；可按单批 ≤500 案校验）。
  - 服务端行为：
    1. 校验个人 Bearer Token；
    2. 逐项校验 `shareKey` 哈希，筛选出本次真正合法授权的案件集合 `authorizedCases`；
    3. 任一客户端声称持有但 `shareKey` 校验失败/版本过期的案件，单独放入 `rejectedCases: [{ portableCaseId, reason }]`，**不阻断其他合法案件同步**（避免一个旧案卡死整台工作台！）；
    4. 计算 `authorizedCaseSetHash = SHA-256(排序后的 authorizedCases)`：
       - 若客户端本地某案是**新增持有**（之前 `knownCaseIds` 里没有）→ 返回 `snapshotRequiredCaseIds`，客户端**仅按需拉取新增案件的快照**，无需重拉全部 500 案；
       - 其余已同步案件按原 `cursor` 事务边界返回增量事件页（每页默认 200 条，完整事务不拆页）。
    5. **防离线误清空**：若本机因为某个外置盘/坚果云子目录暂未挂载，读不到某案的 `_案件标识.md`，客户端不得向服务器报告“失去权限”并清除本地缓存，而应将该案标为 `folder_unavailable`（只读保留旧缓存，待磁盘恢复后继续同步）。

---

## 6. 数据模型与接口变更清单（遵守 8+1 隔离纪律）

### 6.1 `packages/shared`（Layer 0）

- **新增** `packages/shared/src/caseFolderTag.ts`：纯函数模块
  - `CANONICAL_FOLDER_TAGS`、`FOLDER_TAG_TO_CATEGORY`、`CATEGORY_TO_FOLDER_TAG`
  - `parseCaseFolderTags(dirName)` → `{ tags, categories, status: 'none' | 'matched' | 'conflict' }`
  - `stripCaseFolderTags(dirName)` → `{ ok, nextName?, removedTags, reason? }`
  - `replaceCaseFolderTag(dirName, targetCategory)` → `{ ok, nextName?, reason? }`
  - `prependCaseFolderTag(caseName, category)`
- **增量更新** `packages/shared/src/types.ts`：
  - `CaseBusinessCategory` 新增 `'bankruptcy'`（若 §9 拍板方案 A）；
  - 新增 `CaseIdentityMarker`、`FolderRenamePreview`、`FolderRenameResult`、`CaseFolderSyncState` 等类型。
- **增量更新** `packages/shared/src/kinglexFiling.ts`：兼容性映射（若涉及 `FilingCaseCategory`）。

### 6.2 本机 SQLite `apps/server/src/db.ts`（仅末尾增量追加）

```sql
CREATE TABLE IF NOT EXISTS folder_rename_journal (
  operation_id TEXT PRIMARY KEY,
  case_id TEXT,
  portable_case_id TEXT,
  action TEXT NOT NULL, -- 'dismiss_strip' | 'clear_tag' | 'change_category' | 'restore_add_tag'
  old_path TEXT NOT NULL,
  new_path TEXT NOT NULL,
  backup_metadata_json TEXT,
  backup_marker_text TEXT,
  state TEXT NOT NULL,  -- 'prepared' | 'committed' | 'rolled_back' | 'needs_recovery'
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS case_folder_identity_cache (
  local_case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  portable_case_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  sync_state TEXT NOT NULL DEFAULT 'ok', -- 'ok' | 'duplicate_identity' | 'identity_conflict_copy' | 'identity_mismatch' | 'key_revoked' | 'folder_unavailable'
  detail_json TEXT,
  updated_at TEXT NOT NULL
);
```

### 6.3 中央 PostgreSQL 迁移 `apps/collab-server/migrations/0013_folder_capability.sql`

```sql
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS capability_edit_policy TEXT NOT NULL DEFAULT 'author_only'
    CHECK (capability_edit_policy IN ('author_only', 'all_case_holders')),
  ADD COLUMN IF NOT EXISTS unassigned_access_mode TEXT NOT NULL DEFAULT 'active_workspace_members'
    CHECK (unassigned_access_mode IN ('active_workspace_members', 'grant_list'));

ALTER TABLE case_bindings
  ADD COLUMN IF NOT EXISTS access_mode TEXT NOT NULL DEFAULT 'grant_list'
    CHECK (access_mode IN ('grant_list', 'folder_capability')),
  ADD COLUMN IF NOT EXISTS share_key_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
  ADD COLUMN IF NOT EXISTS business_category TEXT,
  ADD COLUMN IF NOT EXISTS key_rotated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS key_rotated_by UUID;

ALTER TABLE case_bindings
  ADD CONSTRAINT case_bindings_capability_key_chk
  CHECK (access_mode <> 'folder_capability' OR share_key_hash IS NOT NULL);

CREATE TABLE IF NOT EXISTS case_key_events (
  workspace_id TEXT NOT NULL,
  event_id UUID NOT NULL,
  portable_case_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('registered', 'rotated')),
  key_version INTEGER NOT NULL,
  actor_member_uuid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, event_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid)
);
```

> 说明：现有存量行默认保持 `access_mode = 'grant_list'`，因此 v0.156 现有 28 项中央测试零破坏；后续新通过文件夹注册的案件统一写入 `access_mode = 'folder_capability'`。

### 6.4 本机 3090 API 变更（严格落入对应模块路由）

**模块 2（`apps/server/src/routes/casesAndDashboard.ts`）**
- `POST /api/cases/:caseId/folder-tag/preview`：预览消除/替换标记后的「原文件夹名 → 新文件夹名」、是否顶层同步根、是否冲突。
- `POST /api/cases/:caseId/folder-tag/clear`：清除类型标记（不移出），需确认。
- `PATCH /api/cases/:caseId/category`：修改案件分类并可选同步替换文件夹名标记（默认同步，返回改名结果与失败原因）。
- `POST /api/cases/:caseId/identity/resolve-duplicate`：解决复制文件夹导致的重复 ID / 重复协作码。
- `POST /api/cases/:caseId/identity/resolve-conflict-copy`：解决 `_案件标识 (冲突副本).md`。
- `POST /api/scan/tags`：按 5 类标记与内标识快速扫描（零 AI、毫秒级），返回 `matched`、`tag_conflict`、`nested_tagged_case`、`category_rule_conflict`、`duplicate_identity` 分组。
- 现有 `POST /api/cases/:caseId/dismiss` / 批量移出 / `restoreDismissal` 兼容扩展 `stripFolderTag?: boolean`（默认 `true`）与 `addFolderTag?: boolean`。

**模块 3（`apps/server/src/routes/teamCollab.ts`）**
- `GET /api/team-collab/config`：返回脱敏状态（服务器地址、`workspaceId`、`memberUuid`、`displayName`、是否已配置 Token、**绝不返回 Token 明文**）。
- `PUT /api/team-collab/config`：保存服务器地址 + 个人 Token（先调中央 `/whoami` 验活，校验通过后以 `0600` 原子写入 `~/.litigation-harness/team-collab/remote.json`）。
- `DELETE /api/team-collab/config`：解除本机云端绑定（二次确认；不删本机私有日志与草稿）。
- `POST /api/cases/:caseId/collab/register`：用本案 `_案件标识.md` 主动登记到云端（无标识文件则自动复用 `portableCaseId` 生成）。
- `POST /api/cases/:caseId/collab/rotate-key`：重置本案云端协作码（需二次确认 + 当前 `keyVersion`）。

### 6.5 中央 `collab-server` API 变更

- `GET /v1/workspaces/:workspaceId/whoami`：验证 Bearer Token，返回 `{ workspaceId, memberUuid, displayName, role, capabilityEditPolicy, unassignedAccessMode, epoch, authzVersion }`（供本机设置页「测试连接」）。
- `POST /v1/workspaces/:workspaceId/cases/register-by-folder`：首次登记或核验已有案件能力码（`X-Case-Share-Key`）。
- `POST /v1/workspaces/:workspaceId/cases/:portableCaseId/rotate-key`：验证旧码与确认单后轮换 `share_key_hash` 并递增 `key_version`。
- `POST /v1/workspaces/:workspaceId/sync/pull`：携带 `cursor` + `caseProofs[]`，返回增量事件、新增需拉快照案件清单、以及单案拒绝列表（`rejectedCases`）。
- **轻量管理接口（仅 `role === 'admin'` 可调）** + 配套 CLI：
  - `POST /v1/workspaces/:workspaceId/admin/members`（新增成员，自动生成 `memberUuid`）
  - `PATCH /v1/workspaces/:workspaceId/admin/members/:memberUuid`（启用/停用/离职）
  - `POST /v1/workspaces/:workspaceId/admin/members/:memberUuid/tokens`（签发新电脑 Token，明文仅返回一次）
  - `POST /v1/workspaces/:workspaceId/admin/tokens/:tokenId/revoke`（吊销指定电脑 Token）
  - `GET /v1/workspaces/:workspaceId/admin/members`（只读查看成员与活跃 Token 数，**不返回 Token 哈希或明文**）

> 现有一切单案读写端点（`logs`、`todos`、`daily-batches`、`confirmations`、`log-backups`）在 `case_bindings.access_mode = 'folder_capability'` 时统一校验 `X-Case-Share-Key`；`access_mode = 'grant_list'` 时继续走原有 `resource_grants` 逻辑。

### 6.6 桌面端 UI 改造点（仅桌面端）

1. **设置页新增「云端协作配置」卡片**（建议独立组件 `TeamCollabSettings.tsx`，挂载于 `SettingsModal.tsx`）：
   - 输入协作服务器 HTTPS 地址、个人 Key（密码框粘贴，保存后仅显示脱敏掩码）；
   - 「测试连接并保存」→ 回显所属工作区、姓名、角色；
   - 显示本机 `COLLAB_MODE`（`local` / `remote`）、同步状态、最后同步时间、待核实操作数；
   - 管理员角色额外可见「成员与电脑钥匙」管理入口（新增同事、发新电脑 Key、一键离职吊销，明文 Key 弹窗一次性复制）。
2. **「案件总览 / 扫描」页**：
   - 增加「按标记快速扫描」按钮（`【民事】【刑事】【法顾】【专项】【破产】` 五类筛选统计卡，若 §9 选方案 A）；
   - 分类展示冲突提示条：多标记冲突、嵌套带标记子目录、合同审查硬规则冲突、复制撞 ID、标识冲突副本。
3. **移出平台 / 改分类 / 清除标记确认弹窗**：
   - 显著展示 **`原文件夹名 → 新文件夹名`** 预览；
   - 顶层同步根无法改名时显示黄色提示框说明“已改为仅写入内部排除标记”。
4. **单案页「案件资料」或顶栏协作徽标**：
   - 显示云端状态（`已接入云端协作` / `仅本机` / `密钥已更新请等待坚果云同步` / `重复 ID 已暂停同步`）；
   - 提供「重置本案云端协作码」（二次确认，用于把某同事移出坚果云共享文件夹后踢人收权）。

---

## 7. 分阶段实施路线图

建议严格拆成 4 个独立分支/里程碑，每阶段独立验收通过后再合并 `main`：

| 阶段 | 交付内容 | 是否依赖云端 | 验收方式 |
| :--- | :--- | :---: | :--- |
| **P1：纯规则与 `_案件标识.md` 底座** | `packages/shared/src/caseFolderTag.ts`、`bankruptcy` 分类、`_案件标识.md` 读写、`SKIP_FILE_NAMES`、快速扫描器与重复 ID/冲突副本拦截 | 否（纯本机） | 单元测试 + 临时目录真实文件夹扫描 + `pnpm build && pnpm test:all` |
| **P2：反向修订改名与跨机重定位** | `renameCaseFolderSafely()`、`folder_rename_journal`、移出消除标记、改分类替换标记、顶层同步根保护、二次确认预览弹窗、按 `portableCaseId` 重定位 | 否（纯本机） | 集成测试（含回滚、重名、空名、同步根阻断、跨机改名模拟）+ 隔离浏览器验收 |
| **P3：云端能力凭证协议与设置 UI** | `0013_folder_capability.sql`、`X-Case-Share-Key`、`register-by-folder`、`rotate-key`、`sync/pull`、`whoami`、轻量 `admin` API/CLI、`TeamCollabSettings.tsx` | 否（嵌入式 PG） | 真实嵌入式 PostgreSQL 联调（A/B 双端、单人双机、无文件夹拒访、踢人轮换、离职吊销）+ 隔离浏览器验收 |
| **P4：阿里云试点部署与真机验收** | 复核主机 `47.107.140.75` 内存余量（不足则独立开小机）、部署 `lianyue-pilot` + HTTPS、两台真实电脑连接云端测试、存量案卷 dry-run 补建 `_案件标识.md`、落实异机备份与容灾验收 | 是（需单独授权） | 真实双机验收报告 + 备份恢复演练通过后再切换 `COLLAB_MODE=remote` |

---

## 8. 验收标准与测试用例矩阵

| 编号 | 场景 | 预期结果 |
| :--- | :--- | :--- |
| **T1** | 文件夹命名为 `【民事】张三诉李四`、`2026【刑事】王某`、`XX公司【法顾】`、`尽调【专项】`、`【破产】YY公司` | 无需 AI，100% 准确识别为 5 类对应案件并自动生成 `_案件标识.md` |
| **T2** | 文件夹名为 `民事起诉状`、`[民事]参考资料`、`破产法笔记` | **不命中**任何标记，不误登记为案件 |
| **T3** | 文件夹名为 `【民事】【刑事】某案` | 标为 `tag_conflict`，不自动猜类别，等待律师人工选定 |
| **T4** | 文件夹名为 `【专项】某公司合同审查` | 触发 `category_rule_conflict`，提醒常年顾问硬规则，不静默计入 `non_litigation` 且不擅自改名 |
| **T5** | 文件夹名为 `【法顾】某集团` 下存在子目录 `【民事】诉讼案` | 子目录标为 `nested_tagged_case` 提示人工确认，既不吞掉也不静默平铺 |
| **T6** | 在工作台对 `【民事】张三诉李四` 执行「移出平台」 | 先预览 `【民事】张三诉李四 → 张三诉李四`；二次确认后先写 `excluded: true` + `_并非案件项目.md`，再改文件夹名消除 `【民事】`；原文件夹内材料完好无损 |
| **T7** | 文件夹名仅叫 `【民事】` 或父目录下已存在同名 `张三诉李四` 时尝试消除标记 | 拦截改名（空名 / `409 FOLDER_NAME_CONFLICT`），不覆盖、不损坏登记 |
| **T8** | 该案卷目录本身就是坚果云顶层同步根时尝试移出平台 | **拒绝改物理目录名**，降级为只写内部排除标记并显著提示用户 |
| **T9** | 改分类 `【民事】张三诉李四` → `刑事` | 文件夹改名为 `【刑事】张三诉李四`，`_案件标识.md` 的 `portableCaseId` 和 `caseShareKey` **不变**；电脑 B 同步后通过 `portableCaseId` 自动重定位路径，历史日志不断链 |
| **T10** | 反向改名后人为模拟 DB 更新失败 | 自动反向 `fs.renameSync` 恢复原目录名及备份元数据，journal 记 `rolled_back` |
| **T11** | 把老案卷整个复制粘贴改名为新案子（连 `_案件标识.md` 一起复制） | 扫描立即拦截双路径并暂停两案云端同步（`duplicate_identity`），人工选择新案后仅更新新文件夹为新 ID + 新协作码，原案不受影响 |
| **T12** | 出现 `_案件标识 (冲突副本).md` | 暂停云端同步并弹窗人工选择，严禁静默删除冲突副本 |
| **T13** | 同事 B 持有有效个人 Key，但电脑里**没有**案卷 A 文件夹 | 即使同事 B 猜中 `case_8046cd62`，请求云端日志/导出/备份一律 `403`，不泄露案件是否存在 |
| **T14** | 居君办公室与家里两台电脑均持有居君个人 Key，坚果云同步了私密案 | 私密案日志/待办/版本在居君两台电脑自动双向同步，对同事 B 仍完全不可见 |
| **T15** | 同事 B 获坚果云共享案卷 A 文件夹（内含 `_案件标识.md`） | 同事 B 电脑扫到后无需管理员去数据库加权限，自动可读写案卷 A 云端日志与待办 |
| **T16** | 将同事 B 移出案卷 A 共享文件夹并点击「重置本案云端协作码」 | `key_version` 递增、`portableCaseId` 不变；同事 B 旧码立即 `403 CASE_KEY_REVOKED`；同事 C 同步新文件后照常协作 |
| **T17** | 管理员将同事 B 标记离职 / 吊销其个人 Token | 即使同事 B 硬盘保留所有 `_案件标识.md`，所有云端请求立即 `401 UNAUTHORIZED` |
| **T18** | 本机设置页粘贴个人 Key 保存 | 写 `~/.litigation-harness/team-collab/remote.json`（权限 `0600`），不在坚果云、不在 `localStorage`、不出现在接口返回值和运行日志中 |
| **T19** | macOS NFD 与 Windows NFC 混合路径、外置盘离线 | 标记解析与改名全 NFC 一致；外置盘离线时标 `folder_unavailable` 只读保留缓存，不删案不清空云端缓存 |

---

## 9. 待拍板决策清单（动工前请确认）

以下 6 个小问题均已给出推荐默认值；如无异议，即可按默认值进入 P1 实施：

1. **`【破产】` 的分类处理**
   - **（推荐）方案 A**：系统正式新增第 5 类业务分类 `bankruptcy`（破产案件），首页卡片和筛选同步升级为 5 类。
   - 方案 B：维持现有 4 类，将 `【破产】` 归入 `non_litigation` 并另打副标签。
2. **括号匹配宽容度**
   - **（推荐）严格全角 `【】`**：只认 `【民事】【刑事】【法顾】【专项】【破产】`，零误扫。
   - 宽松模式：同时认半角 `[民事]`。
3. **协同编辑他人日志的默认权限（`capability_edit_policy`）**
   - **（推荐）`author_only`**：同案持有人都能查看、新增日志、操作待办、看历史和导出备份；但**修改/删除/恢复默认仅作者本人**（防误改同事记录，离职交接由管理员处理）。
   - `all_case_holders`：同案持有人可互相编辑日志（仍走乐观锁防覆盖 + 二次确认）。
4. **未委托 / 日常团队待办（无物理文件夹）可见范围**
   - **（推荐）`active_workspace_members`**：同一工作区内所有在职成员均可协同处理未委托日常待办。
   - `grant_list`：仅手工授权成员可见。
5. **改案件业务分类时是否默认同步改物理文件夹名**
   - **（推荐）默认勾选同步改名**（弹窗预览 `【民事】xxx → 【刑事】xxx`，可手动取消勾选）。
6. **实施范围顺序**
   - **（推荐）先做 P1 + P2（纯本机，立竿见影用上 5 类标记 + 唯一标识 + 反向改名）**，再做 P3（云端能力凭证 + 填 Key 设置页），最后单独核准服务器资源后做 P4（阿里云试点上线）。
