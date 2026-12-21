# -*- coding: utf-8 -*-
"""回归测试入口（审计 A3 约定文件名）。

实际测试主体：
  tests/test_rules.py         规则守卫正反例、WP1 条款库验收样例、WP3 整改动作规则、
                              WP4.1 batch 列结构、脱敏与输出链路、三模式渲染、类型感知；
  tests/test_docx_redliner.py docx 修订写回器（v3.3.0）：w:ins/w:del 修订痕迹、
                              comments 批注、清洁版无批注且接受全部修订、定位失败降级、partial 圈外不写回。
本脚本依次透传运行并保持退出码语义：0=全部通过，1=任一失败。
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TARGETS = [
    os.path.join(HERE, os.pardir, "tests", "test_wps.py"),
    os.path.join(HERE, os.pardir, "tests", "test_rules.py"),
    os.path.join(HERE, os.pardir, "tests", "test_docx_redliner.py"),
    os.path.join(HERE, os.pardir, "tests", "test_metadata.py"),
]


def main():
    failed = []
    for target in TARGETS:
        if not os.path.exists(target):
            print(f"FAIL: 回归主体缺失: {target}")
            failed.append(target)
            continue
        r = subprocess.run([sys.executable, target], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", env={**os.environ, 'PYTHONDONTWRITEBYTECODE':'1','PYTHONIOENCODING':'utf-8'})
        sys.stdout.write(r.stdout or "")
        sys.stderr.write(r.stderr or "")
        if r.returncode != 0:
            print(f"FAIL: 回归测试未全绿: {os.path.basename(target)}")
            failed.append(target)
    if failed:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
