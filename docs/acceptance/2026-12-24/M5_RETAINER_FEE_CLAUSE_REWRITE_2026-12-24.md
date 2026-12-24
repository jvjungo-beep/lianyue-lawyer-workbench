# 模块 5 · 民事委托代理合同收费条款按用户文本重写（2026-12-24）

> 依据：用户 2026-12-24 消息给出 1–4 条收费条款全文。**WIP，未验收、未 push、未 tag、未重启 3090。** 本轮只改 3.4.2 民事委托代理合同第六条（`fee-clauses.json` 与相关服务/UI/测试）；旧 27 份 legacy 未改。刑事、常年顾问合同与程序性模板未改。

## 1. 条款落位（按所选收费方式注入对应段）

| 收费方式 | 注入段落 |
|---|---|
| 固定 `fixed` | 保留标题「六、甲乙双方协商确定，本次法律服务采用以下固定收费模式。」+ 用户第 **1** 条（一审阶段律师费 + 二审阶段律师费 + 免费提起强制执行申请 + 执行立案后权利义务终止） |
| 半风险 `semi_risk` | 标题「…以下半风险代理收费模式。」+ 用户第 **2** 条 + 第 **4** 条（非现金受偿基数 + 告知确认） |
| 全风险 `pure_risk` | 标题「…以下全风险代理收费模式。」+ 用户第 **3** 条 + 第 **4** 条 |

- 用户原文的编号（1/2/3/4）保留；第 4 条只在风险收费（半风险/全风险）中注入（其内容均围绕「风险代理律师费」，固定收费不适用）。
- 金额按用户原文的「…元」位置填**数字金额**（如 `25000元`），费率按「…%」位置填**数字**（如 `12.5%`）；不再用旧版的「大写金额」和「百分之…（…%）」写法。占位符：`{{UPFRONT_FEE_SHORT}}`（一审/前期金额）、`{{SECOND_INSTANCE_FEE_SHORT}}`（二审阶段金额）、`{{RISK_RATE_NUM}}`（比例数字）。
- 固定收费旧段（三个工作日一次性付清、二审按一审 60%、仅代理执行立案等）与风险收费旧段（含“前期律师费仅为一审阶段费用”“前期不退”等）**按用户新文本整体替换**，不再保留。
- 半风险/全风险第 4 条完整照用户原文（含「第（2）项、第（3）项金额均无法确定的，以第（1）项金额为计算基数」「交付或过户登记之日起10日内」「已收各项律师费不予退还」「不以全部债权清偿完毕为条件」「乙方代收、代管回款的，有权直接从中扣收律师费」以及「甲方确认：…」告知）。
- 注意：这是**按 feeType 选段**的落位（固定→1、半风险→2+4、全风险→3+4）。若你希望每份合同同时保留 1–4 全部段落，请告知再改。

## 2. 新增/改动的代码

- `apps/server/vendor/litigation-retainer-generator/assets/templates-342/fee-clauses.json`：三类 `feeClauses` 重写；`config.json` 的 `feeClauses` 同步为同一文本（`generate_342.py` 实际读取 `fee-clauses.json`）。
- `apps/server/vendor/litigation-retainer-generator/generate_342.py`：
  - `parse_fee_342` 为半/全风险补充 `risk_rate_num`（纯数字费率）；
  - `normalize_342` 新增输入 `second_instance_fee`；固定收费按 `_money()` 解析为 `second_instance_fee_short`，缺省填 `______` 并加入 `pending_items`（「二审阶段律师费未填写，已在文书中留空待补」）；替换表增加 `SECOND_INSTANCE_FEE_SHORT`、`RISK_RATE_NUM`。
- `packages/shared/src/types.ts`：`RetainerGenerateRequest.secondInstanceFee?: string`（固定收费二审阶段律师费；仅 civil+fixed）。
- `apps/server/src/retainer342Service.ts`：`feeDescForRequest` 接受 `secondInstanceFee`（非固定收费传入则报 `RetainerInputError`）；`hasFee` 计入该字段；生成输入传 `second_instance_fee`；`inputsSnapshot` 记录 `secondInstanceFee`。
- `apps/web/src/components/CaseIntakeFeeFields.tsx`：费用表单 `CaseIntakeFeeField` 增加 `secondInstanceFee`；民事固定收费显示「一审阶段律师费（元）」「二审阶段律师费（元，可留空）」；说明「二审可留空，文书中留空待补」。
- `apps/web/src/components/CaseIntakeWizard.tsx`：表单状态/草稿恢复/生成指纹/342 请求加入 `secondInstanceFee`（仅 civil+fixed+非仅所函时发送）。
- 测试：`apps/server/src/tests/retainer342.test.ts` 更新旧收费文案断言并新增「固定收费二审阶段律师费可留空待补；风险收费不接受该字段」；新增 `apps/web/src/retainerFeeFieldWiring.test.ts`（表单与向导接线）。
- 未改：模板 DOCX（manifest 哈希不需要重算）、旧 27 份 legacy、模块 4 文件、数据库迁移。

## 3. 验证

- `pnpm build` exit 0（日志 `/private/tmp/m5-fee-2026-12-24-logs/build.log`）。
- `pnpm test:all` exit 0：服务端 **655/655**、Web **128/128**、Legal MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 PASS（日志 `/private/tmp/m5-fee-2026-12-24-logs/testall.log`）。
- 定向 `apps/server/src/tests/retainer342.test.ts` **7/7 pass**（新增第 7 项）。
- 隔离 Chrome UI E2E（新目录 `/private/tmp/m5-342-ui-e2e-2026-12-24/`，PORT=3252，复制上一版脚本并改端口/新标签名；**未运行会删旧目录的原 3251 脚本**）：**4/4 PASS、console/pageerror=0**；`/private/tmp/m5-342-ui-e2e-2026-12-24-run.log`。填「一审阶段律师费 25000 / 二审阶段律师费 18000」→ 生成 6 份文书 → 留痕 1 条；生成的 `1 民事委托代理合同.docx` 已核对为：
  - 「六、甲乙双方协商确定，本次法律服务采用以下固定收费模式。」
  - 「1.甲方应在本合同签订后三日内支付一审阶段律师费25000元。…支付二审阶段律师费18000元。…免费提起强制执行申请。…权利义务即时全部终止。」
- 样例重生成：新目录 `/Users/zhou/Downloads/ds workstation/lianyue workstation/模块5_3.4.2_最新样例_2026-12-24/`（复制 2026-12-23 的 8 组 39 份 DOCX，仅替换 6 份 `1 民事委托代理合同.docx`；旧样例目录未动）。新样例固定收费采用：个人一审 25,000 / 二审 18,000，公司一审 50,000 / 二审 30,000；半风险 20,000 + 12.5%，全风险 15%。6 份合同的其余文本与旧样例逐段比对无差异（仅收费段落变化）。

## 4. 边界 / 未做

- 旧 27 份 legacy 模板的收费条款为旧文案，**本轮未改**（当前向导固定走 3.4.2；legacy 仍当兼容路径保留）。
- 固定收费的「二审阶段律师费」为可选字段；没填时文书写 `______` 并进入 `pendingItems` 提示，不会编造金额、也不再按旧 60% 自动推算。
- 没有做 WPS/Word 目视验收（本轮仅文本抽取核对 + Chrome 生成）；未做真实案件业务验收。
- 未 push/tag/重启 3090（按分支 WIP 约定）。

## 5. 复跑

```
pnpm build
pnpm --filter @litigation/server test     # 或 node_modules/.bin/tsx --test src/tests/retainer342.test.ts（apps/server 下）
pnpm test:all

# UI E2E（隔离 3252，会重建自己的 /private/tmp/m5-342-ui-e2e-2026-12-24 目录，不会碰旧目录）
node /private/tmp/m5-342-ui-e2e-2026-12-24.mjs
```
