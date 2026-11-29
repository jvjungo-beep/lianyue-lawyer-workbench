# v0.35 仿宋字体与“并非案件项目”可逆标识

2026-11-29，以 v0.34 为基线。本轮补齐律师文书必需的仿宋字体，并将误收录资料包的处理从单纯“已排除”升级为含义明确、可恢复、留有本地标识的“并非案件项目”。

## 一、改动背景与思路

1. 律师常用文书需要仿宋，轻量编辑器不能只提供英文字体或简单依赖系统默认替代。
2. SuperDoc 选中仿宋后，导出 XML 只写 `ascii`／`hAnsi`，遗漏 Word 中文排版关键的 `eastAsia`，必须补齐，不能只看界面下拉值。
3. 某些目录确实只是资料包，不是案件。除了从在办统计中排除，还应在原目录留下人工可读懂、后续可恢复的 MD 标识。
4. 不移动或删除资料包材料，不改变原有在办／结案待归档／已归档状态；恢复时只移除标识文件。

## 二、修改文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| 字体选项 | `apps/web/src/components/SuperDocEditor.tsx` | 字体下拉新增仿宋，保留原字体；使用本机 STFangsong 做渲染映射 |
| 中文字体保存 | `apps/server/src/docxFonts.ts` | 对明确的中文字体补齐缺失的 `w:eastAsia`，其他 DOCX 部件与字体不动 |
| 共用保存链 | `apps/server/src/docxEdit.ts` | 回写、哈希和大小统一使用规范化后的 DOCX Buffer |
| 资料包状态 | `apps/server/src/caseExclusion.ts` | 新增 `setCaseExcluded` 与 `_并非案件项目.md` 的生成、恢复删除和失败回滚 |
| 服务端接口 | `apps/server/src/index.ts` | `/api/cases/:caseId/exclude` 使用统一资料包标识逻辑 |
| 单案状态 | `apps/web/src/components/CaseInfoPanel.tsx` | 下拉增加“并非案件项目”，支持恢复为在办／待归档／已归档 |
| 总览与通知 | `apps/web/src/App.tsx`、`apps/web/src/components/CasesOverview.tsx` | 筛选、按钮及通知统一为“并非案件项目” |
| 测试 | `apps/server/src/tests/superdocEditor.test.ts`、`wordEditorAndExclusion.test.ts` | 新增仿宋映射断言、MD 内容与恢复删除断言 |

## 三、MD 标识约定

文件位于原目录根下：`_并非案件项目.md`，包含：

- 标识类型；
- 原案件 ID、原案件名称；
- 标记时间；
- 原工作状态；
- 资料包未被移动或删除的说明；
- 在工作台“并非案件项目”分类中恢复的方法。

标记时同步 `profile.excluded` 与 `_案件摘要.md` 的 `是否排除: true`。恢复时同步为 false 并删除标识文件，原材料及原工作状态不变。文件写入或删除失败时回滚 profile，避免界面状态与磁盘标识不一致。

## 四、验证记录

### 自动化

```bash
pnpm test && pnpm build
```

- **66 / 66 测试通过，0 失败**，全仓构建通过。
- 新增测试模拟 SuperDoc 漏掉 `eastAsia` 的 DOCX，保存后验证 `ascii`、`hAnsi`、`eastAsia` 均为仿宋。
- 资料包测试验证 MD 类型、案件 ID、不删材料说明以及恢复后文件移除。

### 真实浏览器与 DOCX

1. 窄侧栏的溢出菜单 → 字体下拉中可看到并选择“仿宋”，原有 Arial、Courier New、PingFang SC、Times New Roman 保留。
2. 首次保存发现 XML 只有 `ascii="仿宋"` 和 `hAnsi="仿宋"`，未视为验收通过；补齐服务端规范化后重新实测。
3. 最终目标段落同时具有 `ascii="仿宋"`、`hAnsi="仿宋"`、`eastAsia="仿宋"`，生成独立保存备份。
4. 初版 `families` 注册导致一次约 40 秒导出等待；移除多余注册、仅保留本机映射后，最终一次保存约 **6.8 秒**完成。
5. 下拉选择“并非案件项目”，实际生成 MD，读取确认原案件 ID、名称、原状态及恢复说明完整。
6. 恢复为在办后，MD 不再存在，总览恢复“在办案件 1、并非案件项目 0”。
7. 全部操作使用 `.e2e-runtime/onlyoffice-ui` 隔离案卷，没有修改真实案卷。

## 五、注意事项与遗留

1. 不应只根据字体下拉的显示值宣称字体保存成功；中文 DOCX 必须检查 `eastAsia`。
2. 中文字体规范化只补缺失属性，不覆盖已有的 `eastAsia`，避免破坏其他原文设置。
3. 目前“已排除”只是内部布尔字段名，界面统一称“并非案件项目”；未改数据库结构。
4. 后续可增加字体粗细、字号、行距等更多律师常用预设，但仍保持轻量定位，复杂排版交给 WPS／Word。
