#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
去除生成图自带的 AI 标识 + 重建全部派生资源
--------------------------------------------
ImageGen 产出的图片右下角带有一块「AI生成 / WORKBUDDY.」标识（约占图高
6%–8.5%，随图宽缩放）。本脚本统一裁掉底部 9%，再重新生成两档缩略图与 LQIP。

⚠️ 重要：裁掉的是一块「AI 生成合成内容」的显式标识。
   assets/images 下的素材全部只是**设计演示用的占位图**，
   上线前必须替换为摄影师本人拍摄的作品（见 README「替换素材」一节）。
   把 AI 生成的图片当作原创摄影作品发布，既误导观众也不合规。

⚠️ 本脚本**不是幂等的**：每次运行都会再裁掉底部 9%。
   处理自己的无水印原图时，请把 BOTTOM_CUT 改成 0，
   或者只在首次清洗生成图时运行一次。

运行：
    python scripts/crop-ai-label.py
"""

import base64
import io
import json
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
IMG_DIR = ROOT / "assets" / "images"
LQIP_JSON = ROOT / "assets" / "lqip.json"

BOTTOM_CUT = 0.09  # 底部裁切比例，覆盖实测最大的 8.5%
LQIP_WIDTH = 20

# 后缀 -> (长边像素, JPEG 质量, 渐进式)
VARIANTS = {
    "-md": (1000, 80, True),
    "-sm": (560, 78, False),
}

SLUGS = [
    "hero-rain", "land-dune", "land-mist", "land-sea",
    "portrait-craftsman", "portrait-dancer", "portrait-window",
    "self-portrait", "still-branch", "still-cup",
    "street-alley", "street-shadow",
]


def resize_to_long_edge(img: Image.Image, long_edge: int) -> Image.Image:
    """等比缩放到指定长边；只缩不放。"""
    w, h = img.size
    if max(w, h) <= long_edge:
        return img.copy()
    scale = long_edge / max(w, h)
    return img.resize((round(w * scale), round(h * scale)), Image.LANCZOS)


def make_lqip(img: Image.Image) -> str:
    """20px 宽的高斯模糊占位图，用于「显影」动效的起始帧。"""
    w, h = img.size
    small = img.resize((LQIP_WIDTH, max(1, round(h * LQIP_WIDTH / w))), Image.LANCZOS)
    small = small.filter(ImageFilter.GaussianBlur(1.1))
    buf = io.BytesIO()
    small.convert("RGB").save(buf, "JPEG", quality=42, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def main() -> None:
    lqip: dict[str, dict] = {}

    for slug in SLUGS:
        src = IMG_DIR / f"{slug}.jpg"
        if not src.exists():
            print(f"  ! 缺少 {src.name}，跳过")
            continue

        with Image.open(src) as raw:
            w, h = raw.size
            cut = round(h * BOTTOM_CUT)
            clean = raw.convert("RGB").crop((0, 0, w, h - cut))

        # 清洗后的全尺寸写回原文件（1600px 长边已在上一步定型）
        clean.save(src, "JPEG", quality=88, optimize=True, progressive=True)
        cw, ch = clean.size

        lqip[slug] = {
            "src": f"assets/images/{slug}.jpg",
            "w": cw,
            "h": ch,
            "placeholder": make_lqip(clean),
        }

        for suffix, (long_edge, quality, progressive) in VARIANTS.items():
            resize_to_long_edge(clean, long_edge).save(
                IMG_DIR / f"{slug}{suffix}.jpg",
                "JPEG", quality=quality, optimize=True, progressive=progressive,
            )

        print(f"  ✓ {slug:<22} {cw}×{ch}  比例 {cw / ch:.3f}  (裁掉底部 {cut}px)")

    LQIP_JSON.write_text(
        json.dumps(lqip, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8"
    )
    print(f"\n共处理 {len(lqip)} 张，LQIP 已更新，请随后运行 build-lqip-css.py")


if __name__ == "__main__":
    main()
