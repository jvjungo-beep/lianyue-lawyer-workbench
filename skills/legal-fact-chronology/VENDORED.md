# Vendored provenance（legal-fact-chronology）

- 来源：用户提供的 `legal-fact-chronology.zip`（仓库外本机验证资产），解包副本目录名为 `legal-fact-chronology/`。
- 入库日期：2026-12-18（v0.140 轮）。
- 保留：`SKILL.md`、`references/`、`schemas/`、`core/`、`scripts/`（除下述 OCR 子目录）、`tests/test_workflow.py`。
- 移除：所有 `__pycache__` / `*.pyc`；`scripts/ocr/` 整目录（PaddleOCR 子流程及其依赖，按用户口径不接入）。
- 工作台修改：
  - `SKILL.md`、`references/ocr-workflow.md` 改为工作台 PRO 4000 强制 OCR 口径；
  - `tests/test_workflow.py` 显式跳过 2 个 PaddleOCR 子流程测试与 1 个需要可选 PyYAML 的材料清单测试（工作台服务不依赖 YAML）；
  - 新增 `INTEGRATION.md`、`VENDORED.md`。
- 许可：原 zip 与 `SKILL.md` 未发现独立 LICENSE 文件或 SPDX 标识；本轮仅按用户要求纳入内部仓库使用，**对外再分发/商业发布前需确认来源与许可**。`SKILL.md` 原有内容保留，仅按工作台接入需要补充 PRO 4000 OCR 说明。
- 校验：`tests/test_workflow.py` 在本仓库路径、bundled Python 3.12.14（无 PyYAML）下运行 18 项：15 通过、3 显式 skip；不依赖 `/Users/zhou/Downloads/...` 临时路径。
