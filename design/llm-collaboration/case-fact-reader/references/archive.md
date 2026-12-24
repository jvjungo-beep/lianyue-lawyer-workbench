# 案库、补件与新版两表

普通问答和单次两表不要求建库。用户指定已有案件、需要保存批次或希望持续管理时使用案库。先核对目标案件，不凭同名当事人归入其他案件。不要把案件放入安装目录。将案件原件保存在本地，只有获得明确外发授权后才能调用云 OCR。不开启网络也可完成原生文字提取、逐页路由、原图裁切与人工核读回写。

## 选择路径

- 只需两表时按[输出约定](output-contract.md)使用现有模板。用户的原件无需转换为 JSON。
- 批量材料需要程序读取且不建长期案库时，可在本机为本案单独准备临时工作区，按[批次准备](../runtime/workflow.md)执行建案、建批、prepare，读取材料和覆盖清单，核读后直接按普通两表输出。说明未封存及临时工作区位置。不得擅自把临时案件加入正式案件库。
- 需要保留版本或跨批汇总时，进入 [runtime 工作流](../runtime/workflow.md)。其命令从 runtime 目录执行。该目录的 [草稿模板](../runtime/references/draft-templates.md)、[字段契约](../runtime/references/output-contract.md)、[逐页提取](../runtime/references/extraction-rules.md)、[身份](../runtime/references/person-identity-rules.md)、[证据归属](../runtime/references/evidence-content-classification.md)和 [OCR 回写](../runtime/references/ocr-workflow.md)只用于案库底稿。与上层的简版 JSON 分开，不可混用。
- 源码与纯标准库命令行入口兼容 Python 3.9 及以上；需要完整 runtime/OCR 环境时在技能外的虚拟环境使用 Python 3.12，根目录运行 `python3 -m pip install -r requirements.txt`。日常 tables.py 无第三方依赖。离线检查用 `python3 runtime/scripts/ocr/smoke_test.py`，不加 API 参数。

## 状态检查和导出

以下命令从技能根目录运行。路径换为此次实际值。先检查批次，再读取准备阶段产生的真实修订号。目录与材料清单只读，不触发 OCR。

```sh
python3 scripts/archive.py batches --case-root "<案件目录>"
python3 scripts/archive.py materials --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001
python3 scripts/archive.py export --case-root "<案件目录>" --batch "<批次目录名>" --out "<外部新文件.md>"
python3 scripts/archive.py export --case-root "<案件目录>" --out "<外部全案新文件.md>"
python3 scripts/tables.py check "<外部全案新文件.md>"
```

批次查询显示是否封存、当前修订、待处理版本及排除理由。材料查询返回异常、隐藏工作表及逐项 OCR 或视觉核读任务。先解决未读事项或明确其影响。案库内部的两表是固定投影，保留原契约进行封存校验。export 从当前已封存版本另行生成新版人物关系表与案情大事记，逐批核原件、摘要、映射及投影，保留待核提示。没有可用版本或已有汇总失效时，先按工作流重新处理，不用旧版冒充最新。partial 导出仍须明示范围。

复读导出副本，检查关系、回应、转折和证据。程序能够汇集已登记的说法，不会补写原文未记载的因果过程。原稿缺失、有误时回到相应底稿修订，按实际复核结果处理。禁止代填复核人、照抄测试确认记录或直接改封存文件。涉及用户未要求的封存、排除、历史迁移、修复操作时，不自动执行。
