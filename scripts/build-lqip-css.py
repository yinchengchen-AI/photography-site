#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LQIP 样式表生成器
-----------------
把 assets/lqip.json 里每张图的模糊占位图，编译成 styles/lqip.css：

    [data-lqip="hero-rain"] { background-image: url("data:image/jpeg;base64,..."); }

为什么走 CSS 而不是 JS：
  占位图必须在首帧就位，否则「显影」动效的起始帧会是一块空底色。
  CSS 在 <head> 里同步加载，比任何脚本都早，且全站共用一份缓存。

运行（改动素材后重新执行）：
    python scripts/build-lqip-css.py
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "lqip.json"
DEST = ROOT / "styles" / "lqip.css"


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"找不到 {SRC}，请先运行 scripts/prepare-assets.py")

    data = json.loads(SRC.read_text(encoding="utf-8"))

    lines = [
        "/*! 低质量占位图（LQIP）—— 由 scripts/build-lqip-css.py 生成，请勿手工编辑。",
        " *  「显影」动效的起始帧：照片本体加载完成前，先铺一层 20px 的模糊底，",
        " *  再让清晰的影像从中「浮」出来。 */",
        "",
    ]

    for slug in sorted(data):
        item = data[slug]
        lines.append(
            f'[data-lqip="{slug}"] {{\n'
            f"  /* {item['w']}×{item['h']} */\n"
            f"  background-image: url(\"{item['placeholder']}\");\n"
            f"}}"
        )

    DEST.write_text("\n\n".join(lines) + "\n", encoding="utf-8")
    size = DEST.stat().st_size
    print(f"✓ {len(data)} 条占位规则 → {DEST.relative_to(ROOT)}（{size / 1024:.1f} KB）")


if __name__ == "__main__":
    main()
