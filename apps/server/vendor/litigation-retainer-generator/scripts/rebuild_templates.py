#!/usr/bin/env python3
"""显式安装一套已经带占位符的模板；正常生成流程不会调用本脚本。"""

import argparse
from pathlib import Path
import shutil
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate  # noqa: E402


def install_templates(source, destination, force: bool = False):
    source = Path(source).expanduser().resolve()
    destination = Path(destination).expanduser().resolve()
    if destination.exists() and not force:
        raise FileExistsError(f"目标模板目录已存在：{destination}")
    for profile in generate.TEMPLATE_MANIFEST:
        generate.validate_template_profile(profile, source)

    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="retainer-templates-", dir=destination.parent) as td:
        staged = Path(td) / "templates"
        staged.mkdir()
        for profile in generate.TEMPLATE_MANIFEST:
            shutil.copytree(source / profile, staged / profile)
        ready = staged / ".ready"
        if ready.exists():
            ready.unlink()
        for profile in generate.TEMPLATE_MANIFEST:
            generate.validate_template_profile(profile, staged)
        if destination.exists():
            shutil.rmtree(destination)
        shutil.move(str(staged), str(destination))
    return destination


def main(argv=None):
    parser = argparse.ArgumentParser(description="验证并安装诉讼委托材料DOCX模板")
    parser.add_argument("source", help="包含五个模板组合目录的已准备模板根目录")
    parser.add_argument(
        "destination", nargs="?", default=str(generate.TEMPLATE_DIR),
        help="安装目标；默认是当前skill的assets/templates",
    )
    parser.add_argument("--force", action="store_true", help="验证源模板后明确替换目标目录")
    args = parser.parse_args(argv)
    try:
        installed = install_templates(args.source, args.destination, force=args.force)
    except (FileExistsError, generate.TemplateError, OSError) as exc:
        parser.error(str(exc))
    print(f"模板已安装：{installed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
