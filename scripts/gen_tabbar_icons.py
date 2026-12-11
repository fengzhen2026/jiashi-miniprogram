# -*- coding: utf-8 -*-
"""生成家序小程序 tabBar 图标：5 项 × 未选中/选中 = 10 张 81×81 PNG。

用法：python scripts/gen_tabbar_icons.py
依赖：Pillow

设计约定：
- 24×24 线性图标坐标系映射到 81×81 画布，内容区 60×60 居中（四边留白 10.5px）
- 描边 4px、圆角端点，两态共用同一套路径，只换颜色
- 4 倍超采样后 LANCZOS 缩小，避免 81px 下线条锯齿
- 未选中 #98a2b3 / 选中 #3157d5，与 app.json 的 color / selectedColor 一致
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "images" / "tabbar"
OUT.mkdir(parents=True, exist_ok=True)

SS = 4
BOX = 81 * SS
PAD = 10.5 * SS
SCALE = 2.5 * SS
WIDTH = 4 * SS

COLORS = {
    "": (152, 162, 179, 255),
    "_active": (49, 87, 213, 255),
}


def pos(x, y):
    return (int(round(PAD + x * SCALE)), int(round(PAD + y * SCALE)))


def stroke(d, pts, color):
    d.line([pos(x, y) for x, y in pts], fill=color, width=WIDTH, joint="curve")


def draw_icon(name, d, color):
    if name == "home":
        d.rounded_rectangle([pos(3, 5), pos(21, 21)], radius=int(2 * SCALE),
                            outline=color, width=WIDTH)
        stroke(d, [(7, 3), (7, 7)], color)
        stroke(d, [(17, 3), (17, 7)], color)
        stroke(d, [(3, 10), (21, 10)], color)
        stroke(d, [(8, 15), (11, 18), (16, 12)], color)
    elif name == "follow":
        stroke(d, [(4, 8), (17, 8)], color)
        stroke(d, [(14, 5), (17, 8), (14, 11)], color)
        stroke(d, [(20, 16), (7, 16)], color)
        stroke(d, [(10, 13), (7, 16), (10, 19)], color)
    elif name == "memory":
        stroke(d, [(6, 3), (18, 3), (18, 21), (12, 17), (6, 21), (6, 3)], color)
    elif name == "family":
        stroke(d, [(3, 11), (12, 4), (21, 11)], color)
        stroke(d, [(5, 10), (5, 20), (19, 20), (19, 10)], color)
        stroke(d, [(9, 20), (9, 14), (15, 14), (15, 20)], color)
    elif name == "mine":
        d.ellipse([pos(8, 4), pos(16, 12)], outline=color, width=WIDTH)
        d.arc([pos(4, 13), pos(20, 21)], start=180, end=360,
              fill=color, width=WIDTH)
    else:
        raise ValueError("unknown icon: " + name)


def main():
    for name in ("home", "follow", "memory", "family", "mine"):
        for suffix, color in COLORS.items():
            image = Image.new("RGBA", (BOX, BOX), (0, 0, 0, 0))
            draw = ImageDraw.Draw(image)
            draw_icon(name, draw, color)
            image = image.resize((81, 81), Image.LANCZOS)
            target = OUT / (name + suffix + ".png")
            image.save(target, optimize=True)
            print("generated", target.relative_to(ROOT), target.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
