# v0.112 手动勾选登记优先于历史排除标记

验收日期为 2026-12-03，基线为 v0.111。用户指出：已被排除的案件，如果后来通过「添加案件 → 勾选文件夹直接登记」手动勾选，手动选择应优先于之前的排除标记，不能被“已标记为并非案件项目”拦住。

## 一、原行为

- v0.111 为跨机同步增加了 `isPortableExcluded()`：带 `_并非案件项目.md` 或 `_案件元数据.json` excluded=true 的目录，扫描、增量候选、手动登记都跳过。
- 这解决了另一台电脑自动收回的问题，但把「人工明确勾选登记」也一起拦住了；手动选择本质是新的更高优先级指令，应覆盖旧标记。

## 二、新口径

**手动勾选登记 > 历史排除标记。**

- AI 扫描/增量检查：仍自动跳过带标记目录（避免无人确认时收回）。
- 手动登记（添加案件 → 勾选文件夹直接登记）：
  - 自动清除案卷内 `_并非案件项目.md`；
  - 将 `_案件元数据.json` / 旧 profile 的 `excluded` 改为 false，删除 `excludedAt`；
  - 删除本机同一路径的 `case_dismissals` 排除记录；
  - 然后按正常流程登记，并在结果中返回 `overrodeExclusion: true`。
- 若未带 manualOverride 的登记请求遇到标记，仍拒绝并提示改用手动登记。

## 三、实现

- `casePortableMetadata.clearPortableExclusion(rootPath)`：移除人工标记，读取可移植元数据/旧 profile，保留其他字段，将 `excluded` 置 false 并删除 `excludedAt`。
- `registerExistingCaseFolder` 新增 `manualOverride?: boolean`：
  - true 时清除标记、删除同路径本机排除记录，并继续登记；
  - false/缺省时保留 v0.111 的拒绝逻辑；
  - 返回值新增 `overrodeExclusion?: boolean`。
- `/api/scan/register` 请求 item 新增 `manualOverride?: boolean`，透传给登记函数；结果新增 `overrodeExclusion`。
- `buildManualRegistrationItems()` 固定带 `manualOverride: true`；手动登记弹窗结果提示「N 个已覆盖原排除标记」。
- 清除标记后，如果本机已有被 excluded 的案件行，登记路径会把 `excluded` 改回 false 并保存。

## 四、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/casePortableMetadata.ts` | `clearPortableExclusion` |
| `apps/server/src/caseManager.ts` | `manualOverride`、清除标记/排除记录、覆盖结果 |
| `apps/server/src/index.ts` | `/api/scan/register` 透传 manualOverride 与结果字段 |
| `apps/server/src/tests/caseDismissal.test.ts` | 手动覆盖排除标记并重新登记 |
| `apps/web/src/manualCaseRegister.ts`、`.test.ts` | 手动登记 item 带 manualOverride |
| `apps/web/src/components/ManualCaseRegisterModal.tsx` | 覆盖提示 |
| `apps/web/src/api.ts` | 请求/响应类型 |

## 五、已验证

- 服务端：**436 项通过、0 失败**。
- Web：**80 项通过、0 失败**。
- 四包构建通过。
- 回归覆盖：标记目录默认登记被拒绝；同一目录 `manualOverride: true` 登记成功，`_并非案件项目.md` 被移除、`_案件元数据.json` excluded=false、本机排除记录删除。

## 六、边界

1. 手动覆盖只清除当前机器的排除记录与案卷内标记；另一台电脑本机的 `case_dismissals` 记录不会自动删除（但案卷标记已清除，主清单可正常登记）。
2. AI 扫描不会主动覆盖排除标记，只有人工勾选登记才会。
3. 清除标记不删除任何材料文件；只移除 `_并非案件项目.md` 并改写元数据 excluded 字段。
