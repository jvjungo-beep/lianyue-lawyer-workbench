# v0.111 移出平台写入跨机可同步排除标记

验收日期为 2026-12-03，基线为 v0.110。用户反馈：在一台电脑上把某目录标记为「不是案件、移出平台」后，另一台电脑通过坚果云同步同一案卷，又把它扫描识别成案件，两台电脑的案件清单经常错位。用户询问当前到底只是平台内排除，还是案卷文件夹里也写了标记。

## 一、原实现与根因

- 「不是案件，移出平台」调用 `dismissCase()`：只写本机 SQLite `case_dismissals`，从本机删除案件登记；**案卷文件夹内不写任何标记**。
- 另有一个「并非案件项目」动作会写 `_并非案件项目.md` 和 `excluded`，但扫描器此前并不读取该文件。
- 因此，移出只在本机生效；另一台电脑的扫描器看不到任何排除信号，会把同一目录重新登记，造成错位。
- v0.94 的可移植元数据已支持 `excluded`，但 `dismissCase` 没有使用它。

## 二、新口径

**移出平台现在会写入一份可随坚果云同步的排除标记，另一台电脑扫描时据此跳过。**

写入内容（都在案卷根目录，材料原件不动）：

1. `_案件元数据.json`：`excluded: true`、`excludedAt`、原案件资料；
2. `_并非案件项目.md`：人工可读标记，含原案件 ID/名称/标记时间。

约束：

- 不删除、不移动、不改写任何案卷材料；
- 标记写入失败时**取消移出**（fail closed），避免本机删了登记、另一台又收回；
- 恢复登记会先清除 `excluded` 与 `_并非案件项目.md`，再重新登记；
- 本机原有 `case_dismissals` 排除清单继续保留，用于「已排除目录」界面和恢复。

## 三、实现

### 1. 移出写标记

`caseDismissalService.ts`：

- `dismissCase()` 在删除登记前，读取案卷现有可移植元数据，合并后写 `excluded: true` 与 `_并非案件项目.md`；失败则抛错、不删除。
- `bulkDismissCases()` 同样在事务前为每个目录写标记；任一失败整批取消，不删除任何登记。
- `restoreDismissal()` 先把元数据改为 `excluded: false`、移除 `_并非案件项目.md`，再重新登记。

### 2. 扫描/登记跳过

新增 `casePortableMetadata.isPortableExcluded(rootPath)`：

- `_案件元数据.json` 的 `excluded === true`，或存在 `_并非案件项目.md`，即视为排除。

接入：

- `localCaseScanner`：AI 判定为 `case` 时先检查，带标记目录不进入候选；
- `incrementalCaseScanner`：候选列表过滤带标记目录；
- `registerExistingCaseFolder`：手动登记带标记目录时明确报错「已在案卷内标记为并非案件项目，已跳过登记」。

### 3. 已登记但收到标记的案件

`mainCaseList` 增加 `excluded` 过滤：另一台电脑已经登记过的案件，在坚果云同步到 `excluded: true` 后从主清单、分类统计和快速切换中隐藏，不再显示。

### 4. 历史排除记录补写

新增 API `POST /api/case-dismissals/write-portable-markers`（支持 dryRun）：

- 遍历本机 `case_dismissals`，为目录仍存在且尚无标记的记录补写 `_案件元数据.json` excluded 与 `_并非案件项目.md`；
- 目录缺失、快照缺失、已有标记的逐条跳过并报告。

设置 → 已排除目录新增 **写入跨机标记** 按钮：先 dry-run，确认后执行。

## 四、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/casePortableMetadata.ts` | `isPortableExcluded`、marker 写入/删除、内容生成 |
| `apps/server/src/caseExclusion.ts` | 复用统一 marker 写入 |
| `apps/server/src/caseDismissalService.ts` | 单案/批量移出写标记、恢复清标记、历史补写 |
| `apps/server/src/localCaseScanner.ts` | 扫描跳过带标记目录 |
| `apps/server/src/incrementalCaseScanner.ts` | 候选过滤带标记目录 |
| `apps/server/src/caseManager.ts` | 手动登记拒绝带标记目录 |
| `apps/server/src/index.ts` | 历史补写 API |
| `apps/web/src/mainCaseList.ts` | 主清单过滤 excluded |
| `apps/web/src/components/CaseInfoPanel.tsx`、`BulkCaseActionModal.tsx`、`SuspectDismissModal.tsx` | 移出说明改为“写跨机标记、不动材料” |
| `apps/web/src/components/CaseDismissalPanel.tsx` | 写入跨机标记按钮 |
| `apps/web/src/api.ts`、`packages/shared/src/types.ts` | 补写 API 类型 |
| `apps/server/src/tests/caseDismissal.test.ts`、`localCaseScanner.test.ts`、`apps/web/src/mainCaseList.test.ts` | 标记写入、扫描跳过、恢复清标记、excluded 过滤 |

## 五、已验证

- 服务端：**435 项通过、0 失败**。
- Web：**80 项通过、0 失败**。
- 四包构建通过。
- 真实库历史排除清单：20 条；dry-run `wouldWrite=18`、2 条目录不存在；
- 实际补写：**18 个目录写入成功、0 错误**；再次 dry-run 为 `wouldWrite=0`（幂等）；抽查目录已存在 `_并非案件项目.md` 且 `_案件元数据.json` 为 `excluded: true`。
- 3090 已自动重启，健康检查通过。

## 六、遗留与边界

1. 2 个历史排除目录当前不存在/不可访问（迈航卫健委、街电），无法写标记；需要先在坚果云恢复目录，再点一次「写入跨机标记」。
2. 另一台电脑若之前已经登记过某目录，收到同步标记后会从主清单隐藏；但本机的「已排除目录」列表不会自动新增该记录（标记在案卷内，扫描会跳过）。恢复登记请在原移出电脑操作，或手动清除案卷内标记。
3. 移出平台现在会写 `_案件元数据.json` 与 `_并非案件项目.md` 两个文件，已更新界面提示和交接口径；不再宣称“完全不写任何文件”。
4. 扫描器会在每次候选判断时读取案卷元数据/标记，案件量大时略有 IO 增加；当前为按目录读取，未做额外缓存。
