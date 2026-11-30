# -*- coding: utf-8 -*-
"""Adds titles and colour bars to the frames cad/cfd_movie.py rendered and encodes the flow video.

  python cad/cfd_movie_overlay.py <frames folder> <output.mp4> [overlays-only]

Needs Pillow and matplotlib (FreeCAD's bin/python.exe has both) and ffmpeg on the PATH. One overlay picture is drawn
per scene from <frames folder>/scenes.json; ffmpeg lays it over that scene's frames, fades the scene in and out, and
joins the scenes.
"""
import json
import os
import subprocess
import sys

import matplotlib
matplotlib.use("Agg")
from matplotlib import colormaps
from PIL import Image, ImageDraw, ImageFont

frames = os.path.abspath(sys.argv[1])
out = os.path.abspath(sys.argv[2])
info = json.load(open(os.path.join(frames, "scenes.json")))
W, H, FPS = info["width"], info["height"], info["fps"]
FONT, BOLD = "C:/Windows/Fonts/malgun.ttf", "C:/Windows/Fonts/malgunbd.ttf"
INK, MUTED, PANEL = (232, 237, 241, 255), (176, 187, 196, 255), (8, 11, 15, 190)
CMAP = {"U": "viridis", "Cp": "coolwarm", "T": "inferno"}                 # the matplotlib twins of the ParaView presets
BAR_TITLE = {"U": "속력 (m/s)", "Cp": "압력 계수 Cp", "T": "온도 (K)"}

TEXT = {
    "stream": ("유동: 스트림라인",
               "바람은 아래에서 위로 흐릅니다 · 추적 입자는 그 자리의 유속으로 이동 (%g배속) · 색은 속력" % info["slow"]),
    "speed": ("속력", "세로 단면(y = 0)과, 꼬리에서 기수 쪽으로 옮겨 가는 가로 단면"),
    "pressure": ("압력", "기체 표면과 세로 단면의 압력 계수 · 배 쪽은 정체 압력(빨강), 등 쪽과 가장자리는 저압(파랑)"),
    "temperature": (("온도 (속도장에서 환산)", "전엔탈피 보존 · 단열 벽 · 프란틀 수 1 가정으로 환산한 값 · 정체점에서 약 +2.5 K · 에너지 방정식은 풀지 않았습니다")
                    if info.get("temperatureDerived") else
                    ("온도", "단열 벽 · 유입 %g K · 배 쪽 정체점에서 약 2.5 K 상승" % info["tInf"])),
    "vortex": ("후류의 와류 구조", "Q 기준 등위면 (Q = %g s⁻²) · 색은 속력" % info["qIso"]),
}
FOOT = ("정상 RANS k-ω SST · 유입 %g m/s · 사면체 %s개 · 정상 해여서 유동장 자체는 시간에 따라 변하지 않습니다. 움직이는 것은 추적 입자, 단면, 카메라입니다."
        % (info["uInf"], format(info["cells"], ",")))


def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else FONT, size)


def overlay(scene):
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    title, sub = TEXT[scene["name"]]
    f1, f2, f3 = font(44, True), font(23), font(19)
    w = max(d.textlength(title, font=f1), d.textlength(sub, font=f2)) + 56
    d.rounded_rectangle((40, 36, 40 + w, 36 + 124), 16, fill=PANEL)
    d.text((68, 48), title, font=f1, fill=INK)
    d.text((68, 112), sub, font=f2, fill=MUTED)
    wf = d.textlength(FOOT, font=f3) + 44
    d.rounded_rectangle((40, H - 76, 40 + wf, H - 34), 12, fill=PANEL)
    d.text((62, H - 68), FOOT, font=f3, fill=MUTED)
    # colour bar
    lo, hi = scene["range"]
    x0, y0, bw, bh = W - 150, 250, 26, 560
    d.rounded_rectangle((x0 - 28, y0 - 70, W - 36, y0 + bh + 30), 16, fill=PANEL)
    d.text((x0 - 10, y0 - 54), BAR_TITLE[scene["bar"]], font=font(20, True), fill=INK)
    cm = colormaps[CMAP[scene["bar"]]]
    for j in range(bh):
        r, g, b, _ = cm(1.0 - j / (bh - 1))
        d.line((x0, y0 + j, x0 + bw, y0 + j), fill=(int(r * 255), int(g * 255), int(b * 255), 255))
    d.rectangle((x0, y0, x0 + bw, y0 + bh), outline=(200, 208, 214, 255))
    for k in range(5):
        v = hi - (hi - lo) * k / 4.0
        y = y0 + bh * k / 4.0
        d.line((x0 + bw, y, x0 + bw + 7, y), fill=INK)
        label = ("%.1f" % v) if scene["bar"] != "U" else ("%.0f" % v)
        d.text((x0 + bw + 13, y - 12), label, font=font(19), fill=INK)
    path = os.path.join(frames, "overlay_%s.png" % scene["name"])
    im.save(path)
    return path


segments = []
for i, sc in enumerate(info["scenes"]):
    ov = overlay(sc)
    if "overlays-only" in sys.argv[3:]:
        continue
    n, fade = sc["frames"], 12
    seg = os.path.join(frames, "seg_%02d.mp4" % i)
    vf = ("[0:v][1:v]overlay=format=auto,fade=t=in:s=0:n=%d,fade=t=out:s=%d:n=%d,scale=in_range=full:out_range=tv,format=yuv420p[v]"
          % (fade, n - fade, fade))
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-start_number", str(sc["start"]),
                    "-i", os.path.join(frames, "cfd_%05d.png"), "-loop", "1", "-framerate", str(FPS), "-i", ov, "-frames:v", str(n),
                    "-filter_complex", vf, "-map", "[v]", "-r", str(FPS), "-c:v", "libx264", "-preset", "slow", "-crf", "20",
                    "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", seg], check=True)
    segments.append(seg)
    print("scene", sc["name"], n, "frames")

if segments:
    lst = os.path.join(frames, "segments.txt")
    with open(lst, "w") as f:
        f.write("".join("file '%s'\n" % s.replace("\\", "/") for s in segments))
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", "-movflags", "+faststart", out],
                   check=True)
    print("wrote", out)
