#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
字体本地化脚本（拉丁部分）
--------------------------
抓取 Google Fonts 的 CSS，把引用的 woff2 全部下载到 assets/fonts/，
并把 CSS 里的远程 URL 改写成同目录下的相对路径。

为什么必须自托管：
  fonts.googleapis.com / fonts.gstatic.com 在中国大陆访问不稳定，
  部署在阿里云 ECS 上的站点如果引用这两个域名，会出现首屏字体长时间
  回退到系统字体、甚至一直加载不出来的情况。

运行：
    python scripts/fetch-fonts.py
产出：
    assets/fonts/fonts.css   + 一堆 .woff2
"""

import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FONT_DIR = ROOT / "assets" / "fonts"
FONT_DIR.mkdir(parents=True, exist_ok=True)

# 只抓真正用到的字重，避免把 20 个可变字重全拖下来
SOURCES = [
    # 拉丁展示字：Didone 高对比衬线，标题的明暗张力全靠它
    "https://fonts.googleapis.com/css2?family=Bodoni+Moda:ital,opsz,wght@0,6..96,400..900;1,6..96,400..900&display=swap",
    # 拉丁正文
    "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@300;400;500&display=swap",
    # 等宽：EXIF 元数据、日期、编号
    "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@300;400;500&display=swap",
]

# 用现代浏览器 UA 才能拿到 woff2（老 UA 会返回体积大得多的 ttf）
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def main() -> None:
    chunks: list[str] = []
    total = 0
    seen: set[str] = set()

    for css_url in SOURCES:
        css = fetch(css_url).decode("utf-8")
        urls = re.findall(r"url\((https://fonts\.gstatic\.com/[^)]+\.woff2)\)", css)

        for remote in set(urls):
            name = remote.rsplit("/", 1)[-1]
            dest = FONT_DIR / name
            if name not in seen:
                if not dest.exists():
                    dest.write_bytes(fetch(remote))
                total += dest.stat().st_size
                seen.add(name)
            # 远程地址改写为同目录相对路径
            css = css.replace(remote, name)

        chunks.append(f"/* ── {css_url.split('family=')[1].split('&')[0]} ── */\n{css.strip()}")

    header = (
        "/*!\n"
        " * 自托管字体 —— 由 scripts/fetch-fonts.py 生成，请勿手工编辑。\n"
        " * 中文字形不在此处：中文依赖各平台系统字体栈（见 tokens.css），\n"
        " * 以确保手机端零下载、零闪烁。\n"
        " */\n\n"
    )
    (FONT_DIR / "fonts.css").write_text(header + "\n\n".join(chunks), encoding="utf-8")

    print(f"✓ 字体文件 {len(seen)} 个，合计 {total / 1024:.0f} KB → {FONT_DIR.relative_to(ROOT)}")
    print("  注意：真实传输量远小于此，unicode-range 让浏览器按需拉取子集。")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        sys.exit(f"字体抓取失败：{exc}")
