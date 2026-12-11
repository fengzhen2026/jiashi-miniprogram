# -*- coding: utf-8 -*-
"""生成家序首启欢迎屏 hero 背景插画：透明底 + 白色半透明线描。

用法：python scripts/gen_onboarding_hero.py
依赖：Pillow

设计约定：
- 输出 images/onboarding/hero.png，透明 RGBA，叠在 #3157d5→#5b7cfa 深蓝渐变 hero 上
- 640×440 逻辑画布，插画集中在右半（左半留给白色标语，避免抢字）
- 白色线描 + 低 alpha 作为水印式背景，即使与文字重叠也不影响可读性
- 元素：房子 + 两个人 + 带勾日历，呼应「有人接 / 记得住 / 找得回」
- 4 倍超采样后 LANCZOS 缩小，圆角端点，避免锯齿
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "images" / "onboarding"
OUT.mkdir(parents=True, exist_ok=True)

W, H = 640, 440
SS = 4
SW, SH = W * SS, H * SS

img = Image.new("RGBA", (SW, SH), (255, 255, 255, 0))
d = ImageDraw.Draw(img)

INK = (255, 255, 255, 46)       # 主轮廓
SOFT = (255, 255, 255, 30)      # 次要线 / 地面
ACCENT = (255, 255, 255, 58)    # 日历勾（视觉焦点）
LW = 4 * SS
LW_THIN = 3 * SS


def p(x, y):
    return (int(round(x * SS)), int(round(y * SS)))


def line(pts, color=INK, width=LW):
    d.line([p(x, y) for x, y in pts], fill=color, width=width, joint="curve")


def ellipse(box, color=INK, width=LW):
    x0, y0, x1, y1 = box
    d.ellipse([p(x0, y0), p(x1, y1)], outline=color, width=width)


def rect(box, color=INK, width=LW, radius=0):
    x0, y0, x1, y1 = box
    if radius:
        d.rounded_rectangle([p(x0, y0), p(x1, y1)], radius=radius * SS,
                            outline=color, width=width)
    else:
        d.rectangle([p(x0, y0), p(x1, y1)], outline=color, width=width)


def dot(cx, cy, r, color=SOFT):
    d.ellipse([p(cx - r, cy - r), p(cx + r, cy + r)], fill=color)


def draw_scene():
    # 屋顶（人字） + 房身
    line([(388, 206), (490, 122), (592, 206)])
    rect((416, 206, 564, 368), radius=4)
    # 门 + 门把手
    rect((472, 296, 508, 368), radius=3)
    dot(500, 334, 2.5, color=SOFT)
    # 双窗
    rect((436, 238, 466, 270), radius=3, color=SOFT, width=LW_THIN)
    rect((514, 238, 544, 270), radius=3, color=SOFT, width=LW_THIN)
    d.line([p(451, 238), p(451, 270)], fill=SOFT, width=LW_THIN)
    d.line([p(529, 238), p(529, 270)], fill=SOFT, width=LW_THIN)

    # 两个人（站在房前）
    ellipse((414, 332, 446, 364))
    line([(406, 412), (410, 388), (430, 380), (450, 388), (454, 412)])
    ellipse((534, 332, 566, 364))
    line([(526, 412), (530, 388), (550, 380), (570, 388), (574, 412)])

    # 日历（右上）
    rect((548, 58, 628, 130), radius=8)
    line([(548, 80), (628, 80)], color=SOFT, width=LW_THIN)
    d.line([p(568, 46), p(568, 62)], fill=SOFT, width=LW_THIN)
    d.line([p(608, 46), p(608, 62)], fill=SOFT, width=LW_THIN)
    # 勾
    line([(568, 104), (582, 116), (610, 88)], color=ACCENT, width=5 * SS)

    # 地面
    line([(382, 414), (604, 414)], color=SOFT, width=LW_THIN)

    # 装饰点
    dot(360, 150, 3)
    dot(620, 168, 2.5)
    dot(392, 88, 2)
    dot(600, 350, 2.5)
    dot(372, 300, 2)


draw_scene()

out = img.resize((W, H), Image.LANCZOS)
out.save(OUT / "hero.png")

print("saved:", OUT / "hero.png")


def build_preview():
    """合成预览：模拟深蓝渐变 hero + 插画，用于目视检查。"""
    bg = Image.new("RGB", (640, 440))
    px = bg.load()
    for x in range(640):
        t = x / 639
        r = int(49 + (91 - 49) * t)
        g = int(87 + (124 - 87) * t)
        b = int(213 + (250 - 213) * t)
        for y in range(440):
            px[x, y] = (r, g, b)
    bg = bg.convert("RGBA")
    bg.alpha_composite(out)
    bg.convert("RGB").save(ROOT / "_hero_preview.png")
    print("preview:", ROOT / "_hero_preview.png")


build_preview()
