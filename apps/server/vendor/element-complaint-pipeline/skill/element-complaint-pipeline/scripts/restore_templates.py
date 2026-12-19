#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 法律科技实务工具 · 维护者陆凌燕律师（北京德恒·无锡）
"""二进制模板打包 / 还原 —— 让本 skill 能通过 SkillHub 发布。

为什么需要它
------------
SkillHub 服务端**不接受二进制 Office 模板**：上传 `.docx` 会返回
`400 不允许的文件类型`。而 `--dry-run` **不校验文件类型**，所以只有正式发布的
HTTP 400 才暴露。因此二进制模板必须以 **base64 文本**随包分发，安装后再还原成 .docx。

三种模式
--------
    pack    扫描 `assets/*.docx` → 生成 `references/templates-b64.json`（含每文件 md5 与字节数）
    unpack  读载体 → 还原 .docx 到原位，逐文件校验 md5；**已存在且不一致时中止**，不覆盖
    check   只校验，不写文件

用法
----
    python3 scripts/restore_templates.py pack
    python3 scripts/restore_templates.py unpack     # 首次安装后执行
    python3 scripts/restore_templates.py check

注意
----
* **本机开发副本无需 unpack**：本地 `assets/` 本来就保留 .docx 原件，
  `unpack` 对本地是安全的空操作（md5 一致则跳过）。
* `pack` **不会删除** .docx；发布副本里的二进制由 `build_publish_copy.py` 在副本内移除。
* **模板统一放顶层 `assets/`**：Skill 包只允许「根目录/二级目录/文件」两级结构，
  `references/assets/x.docx` 这类三级路径会被判「目录层级超限」。
* 发布用的干净副本由 `skillhub-publisher` 的 `build_publish_copy.py` 生成，
  它读 `.gitignore`，因此被排除的模板不会进载体。
"""
import argparse
import base64
import hashlib
import json
import sys
from pathlib import Path

PATTERNS = ("assets/*.docx",)
PAYLOAD = "references/templates-b64.json"


def collect(skill_dir: Path):
    files = []
    for pat in PATTERNS:
        files.extend(sorted(skill_dir.glob(pat)))
    return files


def md5(p: Path) -> str:
    return hashlib.md5(p.read_bytes()).hexdigest()


def do_pack(skill_dir: Path):
    files = collect(skill_dir)
    if not files:
        sys.exit("❌ 未找到任何 .docx 模板——请确认 assets/ 下存在二进制模板")
    payload = {
        "_readme": "二进制模板的 base64 载体——SkillHub 不接受 .docx，故随包分发此文件；"
                   "安装后运行 `python3 scripts/restore_templates.py unpack` 还原。",
        "files": {},
    }
    for f in files:
        rel = f.relative_to(skill_dir).as_posix()
        payload["files"][rel] = {
            "md5": md5(f),
            "bytes": f.stat().st_size,
            "b64": base64.b64encode(f.read_bytes()).decode("ascii"),
        }
        print(f"  + {rel}  ({f.stat().st_size} 字节 → "
              f"{len(payload['files'][rel]['b64'])} 字符 base64)")
    out = skill_dir / PAYLOAD
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n✅ 已生成 {PAYLOAD}（{len(files)} 个模板，{out.stat().st_size} 字节）")
    return len(files)


def _missing_payload_msg(skill_dir: Path) -> str:
    """载体缺失时的提示：区分「本地工作副本」与「安装后未随包」两种情况。"""
    n = len(collect(skill_dir))
    if n:
        return (f"ℹ️ 本地工作副本无需载体：`assets/` 下已有 {n} 份 .docx 原件，"
                f"`{PAYLOAD}` 由发布流程在发布副本内生成，本地不保留。")
    return (f"❌ 既找不到 `{PAYLOAD}`，`assets/` 下也没有 .docx 原件。\n"
            f"   若这是从商店安装的副本，说明包内缺载体；否则请检查是否误删了 assets/。")


def do_unpack(skill_dir: Path, force=False):
    src = skill_dir / PAYLOAD
    if not src.exists():
        msg = _missing_payload_msg(skill_dir)
        if msg.startswith('ℹ️'):
            print(msg)
            return
        sys.exit(msg)
    payload = json.loads(src.read_text(encoding="utf-8"))
    files = payload.get("files", {})
    if not files:
        sys.exit(f"❌ {PAYLOAD} 中没有任何文件")

    need, skipped, bad = [], [], []
    for rel, meta in files.items():
        norm_rel = rel.replace('\\', '/')
        dst = skill_dir / norm_rel
        if dst.exists():
            if force:
                need.append((dst, norm_rel, meta))
            elif md5(dst) == meta["md5"]:
                skipped.append(norm_rel)
            else:
                bad.append(norm_rel)
        else:
            need.append((dst, norm_rel, meta))

    if bad:
        sys.exit("❌ 下列文件已存在但内容与包内不一致（为避免覆盖你的本地模板，已中止）：\n  - "
                 + "\n  - ".join(bad) + "\n  确认要覆盖请加 --force")

    for dst, rel, meta in need:
        dst.parent.mkdir(parents=True, exist_ok=True)
        data = base64.b64decode(meta["b64"])
        dst.write_bytes(data)
        got = hashlib.md5(data).hexdigest()
        print(f"  {'✅' if got == meta['md5'] else '❌'} 还原 {rel}"
              f"（{len(data)} 字节，md5 {got[:8]}）")
        if got != meta["md5"]:
            sys.exit("❌ md5 校验失败，已中止")

    print(f"\n✅ 完成：新还原 {len(need)} 个，已存在跳过 {len(skipped)} 个")
    if skipped:
        print("   跳过（md5 一致）：" + "、".join(skipped))


def do_check(skill_dir: Path):
    src = skill_dir / PAYLOAD
    if not src.exists():
        msg = _missing_payload_msg(skill_dir)
        if msg.startswith('ℹ️'):
            print(msg)
            return
        sys.exit(msg)
    payload = json.loads(src.read_text(encoding="utf-8"))
    miss, ok = [], 0
    for rel, meta in payload.get("files", {}).items():
        norm_rel = rel.replace('\\', '/')
        dst = skill_dir / norm_rel
        if dst.exists() and md5(dst) == meta["md5"]:
            ok += 1
        else:
            miss.append(rel)
    print(f"载体清单 {len(payload.get('files', {}))} 个：就位且一致 {ok} 个")
    if miss:
        print("缺失或不一致：\n  - " + "\n  - ".join(miss))
        print("→ 运行 `python3 scripts/restore_templates.py unpack` 还原")
    else:
        print("✅ 全部模板就位")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=("pack", "unpack", "check"))
    ap.add_argument("--skill-dir", default=str(Path(__file__).resolve().parent.parent))
    ap.add_argument("--force", action="store_true", help="unpack 时覆盖已存在且不一致的文件")
    a = ap.parse_args()
    d = Path(a.skill_dir).resolve()
    {"pack": lambda: do_pack(d),
     "unpack": lambda: do_unpack(d, a.force),
     "check": lambda: do_check(d)}[a.mode]()
