# S0 预检（preflight）

## 目的
运行前确认环境、模板与三源技能固定版本；任何一项失败都停在 S0，不进入内容生产。

## 步骤

1. 加载本技能；读取 `SKILL.md` 的优先级规则与 `references/pipeline-contract.md`。
2. 定位三源技能目录（默认与本技能同级的用户技能目录；可 `--skills-root` 指定）：
   - `kai-5.9.4`
   - `element-complaint-filler-1.4.4`
   - `humanizer-1.0.0`
3. 运行预检：
   ```bash
   python scripts/preflight.py --out <pipeline>/preflight.json
   ```
   若 PATH 无 python，使用 DSH 自带运行时或系统 Python 3.9+ 解释器（路径由运行环境提供，勿写死用户目录），并把该解释器固定用于后续全部脚本。`preflight.py` 的 `--skills-root` 默认自动识别：已安装布局取技能父目录（含源技能），工作副本回退 `~/.dsh/skills`；也可显式传 `<skills-root>`。
4. 检查结果：
   - `templates.assets_count` 必须为 67（仅官方 67 类，无旧版模板），md5 与 `templates-b64.json` 全部一致；
   - `sources.*.meta_version` 必须为 5.9.4 / 1.4.4 / 1.0.0；source frontmatter 漂移只作 warning 记录；
   - `deps.docx`、`deps.lxml` 为 true。
5. 判断模式：
   - 官方 67 类可匹配且用户要要素式 → `mode=element`；
   - 不在 67 类、用户要求传统式、或 KAI 04–08 文书 → `mode=traditional`；
   - 不明确时先问用户，不猜。
6. 初始化案件流水线目录与交接包草稿：
   ```bash
   python scripts/init_pack.py --case-dir <案件目录> --case-name <案件名> \
     --cause <KAI确认的案由> --role 原告 --mode element \
     --kai-draft <KAI起诉状底稿.md>
   ```
   该脚本生成 `工作底稿/要素式流水线/handoff.json`、`template-map.json` 和 coverage 骨架；不修改任何源技能或原模板。用户自带模板时，改用 `--template-file <路径>`（此时 coverage 为空，仍必须完成实际模板结构实查）。

## 停止条件

- 三源目录缺失或 `_meta.json` 版本不符；
- 模板缺件、md5 不一致、索引校验失败；
- `python-docx`/`lxml` 缺失；
- 案由命中不唯一且用户未确认。

## 输出

`preflight.json`、案件流水线目录、`handoff.json`（draft，含 coverage 骨架）。