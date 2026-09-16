#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
作品素材后处理脚本
------------------
把 AI 生成的原始 PNG 转成网站用的多尺寸渐进式 JPEG，并导出 LQIP（低质量占位图，
用于「显影」加载动效的起始帧）。

运行：
    /Users/yinchengchen/.workbuddy/binaries/python/envs/default/bin/python scripts/prepare-assets.py

产出（写入 assets/images/）：
    {slug}.jpg        长边 1600px，q82 —— 灯箱高清浏览 / 首屏主视觉
    {slug}-md.jpg     长边 1000px，q80 —— 画廊网格（srcset 中间档）
    {slug}-sm.jpg     长边 560px， q78 —— 移动端网格
    assets/lqip.json  每张图的 20px 模糊占位图 data-URI
"""

import base64
import io
import json
import re
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "assets" / "images"
OUT_JSON = ROOT / "assets" / "lqip.json"

# 原始文件名关键片段 -> 语义化 slug
# 因为 ImageGen 会按提示词截断生成文件名，这里用「片段 + 尺寸」双重定位，避免撞名。
RENAME = [
    ("Editorial_fine_art_photograph__", "hero-rain"),        # 首屏主视觉：雨夜街头
    ("Editorial_fine_art_portrait__v_2026-09-16T01-56-16", "portrait-window"),
    ("Editorial_fine_art_portrait__l_", "portrait-craftsman"),
    ("Editorial_fine_art_portrait__v_2026-09-16T01-56-18", "portrait-dancer"),
    ("Fine_art_landscape_photograph__", "land-mist"),
    ("Fine_art_seascape__", "land-sea"),
    ("Fine_art_landscape__landscape__", "land-dune"),
    ("Documentary_street_photograph__2026-09-16T01-56-38", "street-alley"),
    ("Documentary_street_photograph__2026-09-16T01-57-04", "street-shadow"),
    ("Fine_art_still_life__landscape", "still-cup"),
    ("Fine_art_still_life__vertical__", "still-branch"),
    ("Environmental_self_portrait_of_", "self-portrait"),
]

# 输出规格：后缀 -> (长边像素, JPEG 质量, 是否做渐进式)
VARIANTS = {
    "": (1600, 82, True),
    "-md": (1000, 80, True),
    "-sm": (560, 78, False),
}

LQIP_WIDTH = 20


def slugify(path: Path) -> str | None:
    """按 RENAME 规则把原始文件名映射成语义化 slug。"""
    stem = path.stem
    for fragment, slug in RENAME:
        if stem.startswith(fragment):
            return slug
    return None


def resize_to_long_edge(img: Image.Image, long_edge: int) -> Image.Image:
    """等比缩放到指定长边；只缩不放，避免小图被拉伸。"""
    w, h = img.size
    if max(w, h) <= long_edge:
        return img.copy()
    scale = long_edge / max(w, h)
    return img.resize((round(w * scale), round(h * scale)), Image.LANCZOS)


def save_jpeg(img: Image.Image, dest: Path, quality: int, progressive: bool) -> int:
    img.convert("RGB").save(
        dest, "JPEG", quality=quality, optimize=True, progressive=progressive
    )
    return dest.stat().st_size


def make_lqip(img: Image.Image) -> str:
    """生成 20px 宽的高斯模糊占位图，返回 data-URI。"""
    w, h = img.size
    small = img.convert("RGB").resize(
        (LQIP_WIDTH, max(1, round(h * LQIP_WIDTH / w))), Image.LANCZOS
    )
    small = small.filter(ImageFilter.GaussianBlur(1.1))
    buf = io.BytesIO()
    small.save(buf, "JPEG", quality=42, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def main() -> None:
    sources = sorted(SRC_DIR.glob("*.png"))
    if not sources:
        raise SystemExit(f"没有在 {SRC_DIR} 找到待处理的 PNG 素材")

    lqip: dict[str, dict] = {}
    processed: set[str] = set()

    for src in sources:
        slug = slugify(src)
        if slug is None:
            print(f"  ! 跳过未登记的文件：{src.name}")
            continue
        if slug in processed:
            print(f"  ! 重复 slug，已跳过：{src.name} -> {slug}")
            continue
        processed.add(slug)

        with Image.open(src) as raw:
            img = raw.convert("RGB")
            width, height = img.size
            lqip[slug] = {
                "src": f"assets/images/{slug}.jpg",
                "w": width,
                "h": height,
                "placeholder": make_lqip(img),
            }
            for suffix, (long_edge, quality, progressive) in VARIANTS.items():
                out = SRC_DIR / f"{slug}{suffix}.jpg"
                size = save_jpeg(
                    resize_to_long_edge(img, long_edge), out, quality, progressive
                )
                print(f"  ✓ {out.name:<28} {size / 1024:7.1f} KB")

        # 原始 PNG 体积过大，转码完成后删除，源头素材不进入部署包
        src.unlink()

    OUT_JSON.write_text(
        json.dumps(lqip, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8"
    )
    print(f"\n共处理 {len(processed)} 张，LQIP 写入 {OUT_JSON.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
