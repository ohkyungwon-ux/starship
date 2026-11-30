# -*- coding: utf-8 -*-
"""Four views of the flow along the 40-second path in one picture, two by two, and the encode.

  python cad/trajectory_quad.py <stream frames> <speed frames> <pfield frames> <vortex frames> <output.mp4> [test=<frame>]

Each folder holds the frames cad/trajectory_movie.py rendered in that mode (traj_#####.png, traj_scene.json). The four
run in step: streamlines, speed on the plane of the flip, pressure on that plane and on the hull, and the vortices
of the wake. Every quarter gets its title and colour bar, and a strip in the middle gives the time and the phase.
Needs Pillow and matplotlib (FreeCAD's bin/python.exe has both) and ffmpeg on the PATH.
"""
import json
import os
import subprocess
import sys

import matplotlib
matplotlib.use("Agg")
from matplotlib import colormaps
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
folders = [os.path.abspath(a) for a in sys.argv[1:5]]
out = os.path.abspath(sys.argv[5])
TEST = next((int(a.split("=")[1]) for a in sys.argv[6:] if a.startswith("test=")), None)
traj = json.load(open(os.path.join(HERE, "out", "trajectory.json")))
scenes = [json.load(open(os.path.join(f, "traj_scene.json"))) for f in folders]
assert [s["mode"] for s in scenes] == ["stream", "speed", "pfield", "vortex"], [s["mode"] for s in scenes]
rows = traj["rows"][:-1]
N, FPS = len(rows), traj["fps"]
W, H = 1920, 1080
TW, TH = W // 2, H // 2

FONT, BOLD = "C:/Windows/Fonts/malgun.ttf", "C:/Windows/Fonts/malgunbd.ttf"
INK, MUTED, PANEL, ACCENT = (232, 237, 241, 255), (176, 187, 196, 255), (8, 11, 15, 205), (255, 162, 74, 255)
EDGE, RULE = (200, 208, 214, 255), (70, 80, 90, 255)
PHASE = {"descent": "벨리플롭", "ignition": "엔진 점화", "flip": "플립", "landing": "착륙 연소", "catch": "타워 포획", "secured": "포획 완료"}
ROOT = scenes[2].get("pScale", "linear") == "sqrt"
P_HI = scenes[2]["pRange"][1]
# title, what is shown, colour bar: (caption, colour map, low, high, format, scale, square-root scale)
TILES = (
    ("유동: 스트림라인", "추적 입자는 그 자리 유속의 %g배속 · 색은 속력" % scenes[0]["slow"],
     ("m/s", "viridis", scenes[0]["speedRange"][0], scenes[0]["speedRange"][1], "%.0f", 1.0, False)),
    ("속력", "세로 단면 (플립 평면)",
     ("m/s", "viridis", scenes[1]["speedRange"][0], scenes[1]["speedRange"][1], "%.0f", 1.0, False)),
    ("압력", "세로 단면과 기체 표면 · 계기 압력" + (" · 제곱근 눈금" if ROOT else ""),
     ("kPa", "coolwarm", -P_HI, P_HI, "%+.1f", 1e-3, ROOT)),
    ("후류의 와류 구조", "Q 기준 등위면 · 색은 속력 · 비스듬히 본 시점",
     ("m/s", "viridis", scenes[3]["speedRange"][0], scenes[3]["speedRange"][1], "%.0f", 1.0, False)),
)
_fonts = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(BOLD if bold else FONT, size)
    return _fonts[key]


def colour_bar(d, x0, y0, bh, bar):
    caption, cmap, lo, hi, fmt, scale, root = bar
    bw = 14
    d.rounded_rectangle((x0 - 14, y0 - 34, x0 + 78, y0 + bh + 16), 10, fill=PANEL)
    d.text((x0 - 2, y0 - 28), caption, font=font(15, True), fill=INK)
    cm = colormaps[cmap]
    for j in range(bh):
        r, g, b, _ = cm(1.0 - j / (bh - 1))
        d.line((x0, y0 + j, x0 + bw, y0 + j), fill=(int(r * 255), int(g * 255), int(b * 255), 255))
    d.rectangle((x0, y0, x0 + bw, y0 + bh), outline=EDGE)
    if root:                                                    # colour follows sign(v)*sqrt(|v|/hi)
        ticks = [(s * f * hi, 0.5 - s * 0.5 * f ** 0.5) for s in (1, -1) for f in (1.0, 1 / 3.0)] + [(0.0, 0.5)]
    else:
        ticks = [(hi - (hi - lo) * k / 4.0, k / 4.0) for k in range(5)]
    for v, frac in ticks:
        y = y0 + bh * frac
        d.line((x0 + bw, y, x0 + bw + 5, y), fill=INK)
        d.text((x0 + bw + 9, y - 10), "0" if v == 0 and root else fmt % (v * scale), font=font(14), fill=INK)


def static_layer():
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.line((TW, 0, TW, H), fill=RULE, width=2)
    d.line((0, TH, W, TH), fill=RULE, width=2)
    for k, (title, sub, bar) in enumerate(TILES):
        x0, y0 = (k % 2) * TW, (k // 2) * TH + (26 if k >= 2 else 0)     # the lower titles clear the strip in the middle
        w = max(d.textlength(title, font=font(26, True)), d.textlength(sub, font=font(15))) + 36
        d.rounded_rectangle((x0 + 20, y0 + 16, x0 + 20 + w, y0 + 16 + 76), 12, fill=PANEL)
        d.text((x0 + 38, y0 + 22), title, font=font(26, True), fill=INK)
        d.text((x0 + 38, y0 + 62), sub, font=font(15), fill=MUTED)
        colour_bar(d, x0 + TW - 92, (k // 2) * TH + 150, 190, bar)
    note = "궤적은 키프레임 연출값 · 각 시점의 자세와 속도로 정상 해석한 뒤 시간 보간 · 엔진 플룸, 타워, 회전 속도 효과, 플랩 접힘은 포함하지 않음"
    w = d.textlength(note, font=font(15)) + 32
    d.rounded_rectangle(((W - w) / 2, H - 44, (W + w) / 2, H - 12), 9, fill=PANEL)
    d.text(((W - w) / 2 + 16, H - 39), note, font=font(15), fill=MUTED)
    return im


BASE = static_layer()


def overlay(i):
    r = rows[i]
    im = BASE.copy()
    d = ImageDraw.Draw(im)
    moving = r["speed"] > 1.0
    parts = [("T + %4.1f s" % r["t"], ACCENT, font(26, True)), (PHASE[r["phase"]], INK, font(22, True)),
             ("속력 %.0f m/s" % r["speed"], INK, font(20)),
             ("기수와 상대풍 사이 각 " + (("%.0f°" % r["aoaDeg"]) if moving and r["aoaDeg"] is not None else "–"), INK, font(20)),
             ("고도 %.0f m" % r["alt"], INK, font(20))]
    widths = [150, 118, 150, 268, 130]                          # fixed columns: the strip does not jitter as numbers change
    w = sum(widths) + 44
    x, y = (W - w) / 2, TH - 26
    d.rounded_rectangle((x, y, x + w, y + 52), 12, fill=(8, 11, 15, 240), outline=RULE, width=2)
    x += 24
    for (text, ink, f), cw in zip(parts, widths):
        d.text((x, y + 26 - f.size * 0.72), text, font=f, fill=ink)
        x += cw
    return im


if TEST is not None:
    path = os.path.join(folders[0], "quad_test_%05d.png" % TEST)
    tiles = [Image.open(os.path.join(f, "traj_%05d.png" % TEST)).convert("RGB").resize((TW, TH), Image.LANCZOS) for f in folders]
    im = Image.new("RGB", (W, H))
    for k, t in enumerate(tiles):
        im.paste(t, ((k % 2) * TW, (k // 2) * TH))
    im.paste(overlay(TEST), (0, 0), overlay(TEST))
    im.save(path)
    print("wrote", path)
    sys.exit(0)

ov_dir = os.path.join(folders[0], "quad_ov")
os.makedirs(ov_dir, exist_ok=True)
for i in range(N):
    overlay(i).save(os.path.join(ov_dir, "ov_%05d.png" % i), compress_level=1)
print("overlays", N)

cmd = ["ffmpeg", "-y", "-loglevel", "error"]
for f in folders:
    cmd += ["-framerate", str(FPS), "-i", os.path.join(f, "traj_%05d.png")]
cmd += ["-framerate", str(FPS), "-i", os.path.join(ov_dir, "ov_%05d.png")]
fade = 12
graph = "".join("[%d:v]scale=%d:%d:flags=lanczos[t%d];" % (k, TW, TH, k) for k in range(4))
graph += "[t0][t1][t2][t3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[grid];"
graph += ("[grid][4:v]overlay=format=auto,fade=t=in:s=0:n=%d,fade=t=out:s=%d:n=%d,scale=in_range=full:out_range=tv,format=yuv420p[v]"
          % (fade, N - fade, fade))
cmd += ["-frames:v", str(N), "-filter_complex", graph, "-map", "[v]", "-r", str(FPS), "-c:v", "libx264", "-preset", "slow", "-crf", "20",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", out]
subprocess.run(cmd, check=True)
print("wrote", out)
