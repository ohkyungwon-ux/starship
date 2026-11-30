# -*- coding: utf-8 -*-
"""Five views of the flow along the 40-second path in one picture, and the encode.

  python cad/trajectory_grid.py <stream> <speed> <pfield> <temp> <vortex> <output.mp4> [cine=<folder>] [test=<frame>]

Each argument is a folder of frames cad/trajectory_movie.py rendered in that mode (traj_#####.png, traj_scene.json).
The picture is three tiles wide and two high: streamlines, speed, pressure; temperature worked out from the velocity
field, the vortices of the wake, and a sixth tile with the time, the readouts and the speed and drag curves. The
tiles show the middle two thirds of each frame's width, so that the vehicle keeps its size.
With cine=<folder of the cinematic's recorded frames, p2_00000.jpg ...> the sixth tile shows the animated manoeuvre
itself, with the time and the readouts underneath, in place of the curves.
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
folders = [os.path.abspath(a) for a in sys.argv[1:6]]
out = os.path.abspath(sys.argv[6])
TEST = next((int(a.split("=")[1]) for a in sys.argv[7:] if a.startswith("test=")), None)
CINE = next((os.path.abspath(a.split("=", 1)[1]) for a in sys.argv[7:] if a.startswith("cine=")), None)
traj = json.load(open(os.path.join(HERE, "out", "trajectory.json")))
scenes = [json.load(open(os.path.join(f, "traj_scene.json"))) for f in folders]
forces = json.load(open(scenes[0].get("forces") or os.path.join(HERE, "out", "cfd_result", "trajectory_forces.json")))
JETS = bool(scenes[0].get("jets"))                              # the runs include the engine jets
LEFT_OUT = ("엔진 분사는 추력이 같은 상온 공기 제트로 대체 · 타워, 회전 속도 효과, 플랩 접힘은 포함하지 않음" if JETS else "엔진 플룸, 타워, 회전 속도 효과, 플랩 접힘은 포함하지 않음")
assert [s["mode"] for s in scenes] == ["stream", "speed", "pfield", "temp", "vortex"], [s["mode"] for s in scenes]
rows = traj["rows"][:-1]
N, FPS = len(rows), traj["fps"]
W, H = 1920, 1080
TW, TH = W // 3, H // 2
FULL_W = TH * 16 // 9                                           # a frame scaled to the tile's height, before the crop

FONT, BOLD = "C:/Windows/Fonts/malgun.ttf", "C:/Windows/Fonts/malgunbd.ttf"
INK, MUTED, DIM, PANEL = (232, 237, 241, 255), (176, 187, 196, 255), (120, 132, 142, 255), (8, 11, 15, 205)
ACCENT, LINE, EDGE, RULE = (255, 162, 74, 255), (98, 198, 255, 255), (200, 208, 214, 255), (70, 80, 90, 255)
BG = (9, 13, 17)
PHASE = {"descent": "벨리플롭", "ignition": "엔진 점화", "flip": "플립", "landing": "착륙 연소", "catch": "타워 포획", "secured": "포획 완료"}
ROOT = scenes[2].get("pScale", "linear") == "sqrt"
P_HI = scenes[2]["pRange"][1]
SPEED = scenes[1]["speedRange"]
T_LO, T_HI = scenes[3]["tRange"]


def linear(lo, hi, values):
    return [(v, (hi - v) / float(hi - lo)) for v in values]


# title, what is shown, colour bar: (caption, colour map, format, scale, ticks as (value, place down the bar))
SPEED_BAR = ("m/s", "viridis", "%.0f", 1.0, linear(SPEED[0], SPEED[1], [SPEED[1] - (SPEED[1] - SPEED[0]) * k / 4.0 for k in range(5)]))
P_TICKS = ([(s * f * P_HI, 0.5 - s * 0.5 * f ** 0.5) for s in (1, -1) for f in (1.0, 1 / 3.0)] + [(0.0, 0.5)] if ROOT
           else linear(-P_HI, P_HI, [P_HI, P_HI / 2, 0.0, -P_HI / 2, -P_HI]))
TILES = (
    ("유동: 스트림라인", ("추적 입자 %g배속 · 색은 속력 · 주황색은 분사 제트" if JETS else "추적 입자는 그 자리 유속의 %g배속 · 색은 속력") % scenes[0]["slow"], SPEED_BAR),
    ("속력", "세로 단면 (플립 평면)" + (" · 제트 안쪽은 상한 초과" if JETS else ""), SPEED_BAR),
    ("압력", "세로 단면과 기체 표면 · 계기 압력" + (" · 제곱근 눈금" if ROOT else ""), ("kPa", "coolwarm", "%+.1f", 1e-3, P_TICKS)),
    ("온도 (속도장에서 환산)", "세로 단면 · 주변 공기 대비 변화" + (" · 회색은 분사 제트" if JETS else ""), ("K", "inferno", "%+.0f", 1.0, linear(T_LO, T_HI, [2.0, 1.0, 0.0, -1.0] + ([-2.0, -3.0] if T_LO < -3 else [])))),
    ("후류의 와류 구조", "Q 기준 등위면 · 색은 속력 · 비스듬히 본 시점" + (" · 주황색은 분사 제트" if JETS else ""), SPEED_BAR),
)
INFO = (2 * TW, TH)                                             # upper left corner of the sixth tile
CINE_H = TW * 9 // 16                                           # the cinematic keeps its whole width in that tile
_fonts = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(BOLD if bold else FONT, size)
    return _fonts[key]


states = forces["states"]


def cd_at(t):
    if t <= states[0]["t"]:
        return states[0]["cd"]
    for a, b in zip(states, states[1:]):
        if t <= b["t"]:
            return a["cd"] + (b["cd"] - a["cd"]) * (t - a["t"]) / (b["t"] - a["t"])
    return states[-1]["cd"]


# drag along the relative wind: the coefficient between the solved moments, scaled with the pace of the very frame
DRAG = [cd_at(r["t"]) * 0.5 * forces["rho"] * r["speed"] ** 2 * forces["areaRef"] for r in rows]
D_MAX, V_MAX = max(1.0, max(DRAG)) * 1.15, 80.0


def colour_bar(d, x0, y0, bh, bar):
    caption, cmap, fmt, scale, ticks = bar
    bw = 14
    d.rounded_rectangle((x0 - 14, y0 - 34, x0 + 70, y0 + bh + 16), 10, fill=PANEL)
    d.text((x0 - 2, y0 - 28), caption, font=font(15, True), fill=INK)
    cm = colormaps[cmap]
    for j in range(bh):
        r, g, b, _ = cm(1.0 - j / (bh - 1))
        d.line((x0, y0 + j, x0 + bw, y0 + j), fill=(int(r * 255), int(g * 255), int(b * 255), 255))
    d.rectangle((x0, y0, x0 + bw, y0 + bh), outline=EDGE)
    for v, frac in ticks:
        y = y0 + bh * frac
        d.line((x0 + bw, y, x0 + bw + 5, y), fill=INK)
        d.text((x0 + bw + 9, y - 10), "0" if v == 0 and fmt.startswith("%+") else fmt % (v * scale), font=font(14), fill=INK)


def static_layer():
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for k, (title, sub, bar) in enumerate(TILES):
        x0, y0 = (k % 3) * TW, (k // 3) * TH
        w = max(d.textlength(title, font=font(24, True)), d.textlength(sub, font=font(14))) + 32
        d.rounded_rectangle((x0 + 14, y0 + 12, x0 + 14 + w, y0 + 12 + 70), 12, fill=PANEL)
        d.text((x0 + 30, y0 + 17), title, font=font(24, True), fill=INK)
        d.text((x0 + 30, y0 + 54), sub, font=font(14), fill=MUTED)
        colour_bar(d, x0 + TW - 80, y0 + 150, 190, bar)
    for k in (1, 2):
        d.line((k * TW, 0, k * TW, H), fill=RULE, width=2)
    d.line((0, TH, W, TH), fill=RULE, width=2)
    # the sixth tile: title, chart frame, notes
    ix, iy = INFO
    if CINE:
        w = max(d.textlength("연출 영상", font=font(24, True)), d.textlength("키프레임 애니메이션 · 연출값", font=font(14))) + 32
        d.rounded_rectangle((ix + 14, iy + 12, ix + 14 + w, iy + 12 + 70), 12, fill=PANEL)
        d.text((ix + 30, iy + 17), "연출 영상", font=font(24, True), fill=INK)
        d.text((ix + 30, iy + 54), "키프레임 애니메이션 · 연출값", font=font(14), fill=MUTED)
        d.line((ix, iy + CINE_H, W, iy + CINE_H), fill=RULE, width=2)
        tail = "엔진" if JETS else "40초 궤적 준정상 CFD"
        d.text((W - (150 if JETS else 24) - d.textlength(tail, font=font(16, True)), iy + CINE_H + 22), tail, font=font(16, True), fill=MUTED)
        notes = ["CFD는 각 시점의 자세와 속도로 정상 해석한 뒤 시간 보간 · 온도는 속도장에서 환산", LEFT_OUT]
        for j, n in enumerate(notes):
            d.text((ix + 24, iy + CINE_H + 128 + j * 21), n, font=font(13), fill=MUTED)
        return im, None
    d.text((ix + 28, iy + 20), "40초 궤적 준정상 CFD", font=font(30, True), fill=INK)
    d.text((ix + 28, iy + 64), "스트림라인 · 속력 · 압력 · 온도 · 와류 구조", font=font(16), fill=MUTED)
    px0, px1, py0, py1 = ix + 74, ix + TW - 74, iy + 296, iy + 410
    d.text((ix + 28, py0 - 34), "속력 (m/s)", font=font(16, True), fill=LINE)
    d.text((ix + TW - 28 - d.textlength("항력 (MN)", font=font(16, True)), py0 - 34), "항력 (MN)", font=font(16, True), fill=ACCENT)
    d.line((px0, py1, px1, py1), fill=DIM)
    for t in (0, 10, 20, 30, 40):
        x = px0 + (px1 - px0) * t / 40.0
        d.line((x, py1, x, py1 + 5), fill=DIM)
        d.text((x - d.textlength(str(t), font=font(14)) / 2, py1 + 8), str(t), font=font(14), fill=MUTED)
    d.text((px0 - 10 - d.textlength("%.0f" % V_MAX, font=font(14)), py0 - 8), "%.0f" % V_MAX, font=font(14), fill=LINE)
    d.text((px1 + 10, py0 - 8), "%.1f" % (D_MAX / 1e6), font=font(14), fill=ACCENT)
    d.line([(px0 + (px1 - px0) * r["t"] / 40.0, py1 - (py1 - py0) * min(r["speed"], V_MAX) / V_MAX) for r in rows[::3]], fill=LINE, width=3)
    d.line([(px0 + (px1 - px0) * rows[i]["t"] / 40.0, py1 - (py1 - py0) * max(DRAG[i], 0.0) / D_MAX) for i in range(0, N, 3)], fill=ACCENT, width=3)
    for s in states:                                            # the moments that were actually solved
        x, y = px0 + (px1 - px0) * s["t"] / 40.0, py1 - (py1 - py0) * max(s["dragN"], 0.0) / D_MAX
        d.ellipse((x - 4, y - 4, x + 4, y + 4), fill=ACCENT)
    notes = ["궤적은 키프레임 연출값 · 각 시점의 자세와 속도로 정상 해석한 뒤 시간 보간",
             "온도는 전엔탈피 보존, 단열 벽, 프란틀 수 1을 가정해 속도장에서 환산한 값",
             LEFT_OUT]
    for j, n in enumerate(notes):
        d.text((ix + 28, iy + 452 + j * 24), n, font=font(14), fill=MUTED)
    if JETS:
        d.text((W - 150 - d.textlength("엔진", font=font(16, True)), iy + 112), "엔진", font=font(16, True), fill=MUTED)
    return im, (px0, px1, py0, py1)


BASE, PLOT = static_layer()


def engines(d, r, x, y, radius=11, gap=36):
    """One dot per centre engine, lit by its throttle in the animation."""
    for k, thr in enumerate(r["throttle"]):
        cx = x + k * gap
        if thr > 0.02:
            a = int(110 + 145 * min(1.0, thr))
            d.ellipse((cx - radius, y - radius, cx + radius, y + radius), fill=ACCENT[:3] + (a,), outline=ACCENT, width=2)
        else:
            d.ellipse((cx - radius, y - radius, cx + radius, y + radius), outline=DIM, width=2)
        label = str(k + 1)
        d.text((cx - d.textlength(label, font=font(13, True)) / 2, y - 9), label, font=font(13, True), fill=INK if thr > 0.02 else DIM)


def overlay(i):
    r = rows[i]
    im = BASE.copy()
    d = ImageDraw.Draw(im)
    ix, iy = INFO
    if JETS:
        engines(d, r, W - 126, (iy + CINE_H + 33) if CINE else (iy + 123))
    if CINE:
        y = iy + CINE_H
        d.text((ix + 24, y + 8), "T + %4.1f s" % r["t"], font=font(32, True), fill=ACCENT)
        d.text((ix + 226, y + 14), PHASE[r["phase"]], font=font(24, True), fill=INK)
        moving = r["speed"] > 1.0
        items = [("속력", "%.0f m/s" % r["speed"], 0), ("기수와 상대풍 사이 각", ("%.0f°" % r["aoaDeg"]) if moving and r["aoaDeg"] is not None else "–", 128),
                 ("고도", "%.0f m" % r["alt"], 318), ("항력 (CFD)", "%.2f MN" % (DRAG[i] / 1e6), 448)]
        for label, value, dx in items:
            d.text((ix + 24 + dx, y + 60), label, font=font(14), fill=MUTED)
            d.text((ix + 24 + dx, y + 80), value, font=font(24, True), fill=INK)
        return im
    d.text((ix + 28, iy + 100), "T + %4.1f s" % r["t"], font=font(38, True), fill=ACCENT)
    d.text((ix + 270, iy + 108), PHASE[r["phase"]], font=font(28, True), fill=INK)
    moving = r["speed"] > 1.0
    items = [("속력", "%.0f m/s" % r["speed"], 0), ("기수와 상대풍 사이 각", ("%.0f°" % r["aoaDeg"]) if moving and r["aoaDeg"] is not None else "–", 128),
             ("고도", "%.0f m" % r["alt"], 318), ("항력", "%.2f MN" % (DRAG[i] / 1e6), 448)]
    for label, value, dx in items:
        d.text((ix + 28 + dx, iy + 168), label, font=font(15), fill=MUTED)
        d.text((ix + 28 + dx, iy + 192), value, font=font(26, True), fill=INK)
    px0, px1, py0, py1 = PLOT
    cx = px0 + (px1 - px0) * r["t"] / 40.0
    d.line((cx, py0 - 6, cx, py1), fill=(255, 255, 255, 230), width=2)
    return im


def tile(folder, i):
    im = Image.open(os.path.join(folder, "traj_%05d.png" % i)).convert("RGB").resize((FULL_W, TH), Image.LANCZOS)
    return im.crop(((FULL_W - TW) // 2, 0, (FULL_W - TW) // 2 + TW, TH))


if TEST is not None:
    im = Image.new("RGB", (W, H), BG)
    for k, f in enumerate(folders):
        im.paste(tile(f, TEST), ((k % 3) * TW, (k // 3) * TH))
    if CINE:
        im.paste(Image.open(os.path.join(CINE, "p2_%05d.jpg" % TEST)).convert("RGB").resize((TW, CINE_H), Image.LANCZOS), INFO)
    ov = overlay(TEST)
    im.paste(ov, (0, 0), ov)
    path = os.path.join(folders[0], "grid_test_%05d.png" % TEST)
    im.save(path)
    print("wrote", path)
    sys.exit(0)

ov_dir = os.path.join(folders[0], "grid_ov_cine" if CINE else "grid_ov")
os.makedirs(ov_dir, exist_ok=True)
for i in range(N):
    overlay(i).save(os.path.join(ov_dir, "ov_%05d.png" % i), compress_level=1)
print("overlays", N)

cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x%02x%02x%02x:s=%dx%d:r=%d" % (BG + (W, H, FPS))]
for f in folders:
    cmd += ["-framerate", str(FPS), "-i", os.path.join(f, "traj_%05d.png")]
cmd += ["-framerate", str(FPS), "-i", os.path.join(ov_dir, "ov_%05d.png")]
if CINE:
    cmd += ["-framerate", str(FPS), "-i", os.path.join(CINE, "p2_%05d.jpg")]
fade = 12
graph, last = "", "0:v"
for k in range(5):
    graph += "[%d:v]scale=%d:%d:flags=lanczos,crop=%d:%d[t%d];" % (k + 1, FULL_W, TH, TW, TH, k)
    graph += "[%s][t%d]overlay=%d:%d[g%d];" % (last, k, (k % 3) * TW, (k // 3) * TH, k)
    last = "g%d" % k
if CINE:
    graph += "[7:v]scale=%d:%d:flags=lanczos[cine];[%s][cine]overlay=%d:%d[gc];" % (TW, CINE_H, last, INFO[0], INFO[1])
    last = "gc"
graph += ("[%s][6:v]overlay=format=auto,fade=t=in:s=0:n=%d,fade=t=out:s=%d:n=%d,scale=in_range=full:out_range=tv,format=yuv420p[v]"
          % (last, fade, N - fade, fade))
cmd += ["-frames:v", str(N), "-filter_complex", graph, "-map", "[v]", "-r", str(FPS), "-c:v", "libx264", "-preset", "slow", "-crf", "20",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", out]
subprocess.run(cmd, check=True)
print("wrote", out)
