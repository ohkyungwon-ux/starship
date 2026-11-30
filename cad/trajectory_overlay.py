# -*- coding: utf-8 -*-
"""Readouts for the trajectory flow video, and the final encode.

  python cad/trajectory_overlay.py <frames folder> <output.mp4> [cinematic frames folder] [test=<frame>]

Draws one overlay picture per video frame (time, phase, pace, angle between nose and relative wind, drag from the
quasi-steady runs, colour bars, a strip chart with a cursor) and lets ffmpeg lay it over the frames that
cad/trajectory_movie.py rendered. If a folder with the cinematic's recorded frames (p2_00000.jpg ...) is given, that
picture is inset at the lower left so that the flow can be read against the animated manoeuvre.

The layout follows the mode the frames were rendered in (traj_scene.json): both quantities, the speed alone, or the
surface pressure alone. The last one also gets the two vehicle-fixed views and an arrow for the relative wind.
Frames from cad/trajectory_cut3d.py (mode cut3d) bring their own list of what each frame shows: the video then has
more frames than the path, because the time stands still while a cut plane travels, and a panel gives the position
of the three planes.
Needs Pillow and matplotlib (FreeCAD's bin/python.exe has both) and ffmpeg on the PATH.
"""
import json
import math
import os
import subprocess
import sys

import matplotlib
matplotlib.use("Agg")
from matplotlib import colormaps
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
frames = os.path.abspath(sys.argv[1])
out = os.path.abspath(sys.argv[2])
rest = sys.argv[3:]
cine = next((os.path.abspath(a) for a in rest if not a.startswith("test=")), None)
TEST = next((int(a.split("=")[1]) for a in rest if a.startswith("test=")), None)
traj = json.load(open(os.path.join(HERE, "out", "trajectory.json")))
scene = json.load(open(os.path.join(frames, "traj_scene.json")))
forces = json.load(open(scene.get("forces") or os.path.join(HERE, "out", "cfd_result", "trajectory_forces.json")))
JETS = bool(scene.get("jets"))                             # the runs include the engine jets
W, H, FPS = scene["width"], scene["height"], traj["fps"]
MODE = scene.get("mode", "both")
rows = traj["rows"][:-1]
SHOTS = scene.get("shots")                                 # per frame: row of the path, planes at x, y, z, travelling plane
N = len(SHOTS) if SHOTS else len(rows)

FONT, BOLD = "C:/Windows/Fonts/malgun.ttf", "C:/Windows/Fonts/malgunbd.ttf"
INK, MUTED, DIM, PANEL = (232, 237, 241, 255), (176, 187, 196, 255), (120, 132, 142, 255), (8, 11, 15, 205)
ACCENT, LINE, EDGE = (255, 162, 74, 255), (98, 198, 255, 255), (200, 208, 214, 255)
PHASE = {"descent": "벨리플롭", "ignition": "엔진 점화", "flip": "플립", "landing": "착륙 연소", "catch": "타워 포획", "secured": "포획 완료"}
TITLE = {"both": "40초 궤적을 따라가는 준정상 CFD", "speed": "40초 궤적 준정상 CFD · 속력", "pressure": "40초 궤적 준정상 CFD · 표면 압력",
         "cut3d": "40초 궤적 준정상 CFD · 입체 단면", "stream": "40초 궤적 준정상 CFD · 스트림라인",
         "pfield": "40초 궤적 준정상 CFD · 압력", "vortex": "40초 궤적 준정상 CFD · 와류 구조", "temp": "40초 궤적 준정상 CFD · 온도 (속도장에서 환산)"}[MODE]
T_STOP = 27.3                                              # the vehicle hangs from the arms from here on
INSET = (40, H - 40 - 279, 496, 279)                       # x, y, w, h of the cinematic picture
CHART = (W - 40 - 600, H - 40 - 200, 600, 200)
FIXED = scene.get("fixed") or {"names": []}                # vehicle-fixed views rendered next to the main picture
FIXED_AT = [(1130, 84), (1130, 362)]                       # their upper left corners
FIXED_LABEL = {"belly": "배 쪽 (방열 타일 면)", "back": "등 쪽"}
COMPASS = (1140, 716, 62)                                  # centre x, y and radius of the relative-wind arrow
CUTS_AT = (40, 264, 452, 170)                              # x, y, w, h of the panel with the plane positions
# name, what moving it means, index into a shot (1 + axis): in the order the planes travel
CUTS = (("세로 단면", "날개 폭 방향", 2), ("가로 단면", "기체 길이 방향 (＋ 기수 쪽)", 3), ("배면 단면", "배–등 방향 (＋ 배 쪽)", 1))
_fonts = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(BOLD if bold else FONT, size)
    return _fonts[key]


states = forces["states"]


def cd_at(t):
    """Drag coefficient interpolated between the solved moments (held outside them)."""
    if t <= states[0]["t"]:
        return states[0]["cd"]
    for a, b in zip(states, states[1:]):
        if t <= b["t"]:
            k = (t - a["t"]) / (b["t"] - a["t"])
            return a["cd"] + (b["cd"] - a["cd"]) * k
    return states[-1]["cd"]


# Drag along the relative wind: the coefficient is interpolated and scaled with the pace of that very frame, so the
# curve stays consistent with the speed curve between the sparse solved moments.
DRAG = [cd_at(r["t"]) * 0.5 * forces["rho"] * r["speed"] ** 2 * forces["areaRef"] for r in rows]
D_MAX = max(1.0, max(DRAG)) * 1.15
V_MAX = 80.0


def colour_bar(d, x0, y0, bh, title, cmap, lo, hi, fmt, unit_scale=1.0, root=False):
    """`root`: the colour follows sign(v)*sqrt(|v|/hi), so the ticks crowd toward the ends of the bar."""
    bw = 22
    d.text((x0 - 4, y0 - 34), title, font=font(18, True), fill=INK)
    cm = colormaps[cmap]
    for j in range(bh):
        r, g, b, _ = cm(1.0 - j / (bh - 1))
        d.line((x0, y0 + j, x0 + bw, y0 + j), fill=(int(r * 255), int(g * 255), int(b * 255), 255))
    d.rectangle((x0, y0, x0 + bw, y0 + bh), outline=EDGE)
    if root:
        ticks = [(s * f * hi, 0.5 - s * 0.5 * f ** 0.5) for s in (1, -1) for f in (1.0, 1 / 3.0, 0.1)] + [(0.0, 0.5)]
    else:
        ticks = [(hi - (hi - lo) * k / 4.0, k / 4.0) for k in range(5)]
    for v, frac in ticks:
        v, y = v * unit_scale, y0 + bh * frac
        d.line((x0 + bw, y, x0 + bw + 6, y), fill=INK)
        d.text((x0 + bw + 11, y - 11), "0" if root and v == 0 else fmt % v, font=font(17), fill=INK)


def static_layer():
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((40, 36, 40 + 800, 36 + 212), 16, fill=PANEL)
    d.text((66, 48), TITLE, font=font(34, True), fill=INK)
    # colour bars: only the quantities that this video shows
    bars = []
    if MODE in ("both", "speed", "cut3d", "stream", "vortex"):
        bars.append(("속력 (m/s)", "viridis", scene["speedRange"], "%.0f", 1.0))
    if MODE in ("both", "pressure", "cut3d", "pfield"):
        bars.append(("압력 (kPa)" if MODE == "pfield" else "표면 압력 (kPa)", "coolwarm", scene["pRange"], "%+.1f", 1e-3))
    if MODE == "temp":
        bars.append(("온도 변화 (K)", "inferno", scene["tRange"], "%+.1f", 1.0))
    root = scene.get("pScale", "linear") == "sqrt" and any(b[1] == "coolwarm" for b in bars)                      # pressure drawn on a square-root scale
    d.rounded_rectangle((W - 196, 36, W - 36, 36 + 20 + 310 * len(bars) + (26 if root else 0)), 16, fill=PANEL)
    for k, (title, cmap, rng, fmt, scale) in enumerate(bars):
        colour_bar(d, W - 168, 96 + 310 * k, 250, title, cmap, rng[0], rng[1], fmt, scale, root and cmap == "coolwarm")
    if root:
        d.text((W - 172, 96 + 310 * (len(bars) - 1) + 262), "제곱근 눈금", font=font(16), fill=DIM)
    # chart frame
    cx, cy, cw, ch = CHART
    d.rounded_rectangle((cx, cy, cx + cw, cy + ch), 14, fill=PANEL)
    px0, px1, py0, py1 = cx + 54, cx + cw - 54, cy + 40, cy + ch - 34
    d.text((cx + 18, cy + 10), "속력 (m/s)", font=font(17, True), fill=LINE)
    d.text((cx + cw - 18 - d.textlength("항력 (MN)", font=font(17, True)), cy + 10), "항력 (MN)", font=font(17, True), fill=ACCENT)
    d.line((px0, py1, px1, py1), fill=DIM)
    for t in (0, 10, 20, 30, 40):
        x = px0 + (px1 - px0) * t / 40.0
        d.line((x, py1, x, py1 + 5), fill=DIM)
        d.text((x - d.textlength(str(t), font=font(15)) / 2, py1 + 8), str(t), font=font(15), fill=MUTED)
    d.text((px0 - 10 - d.textlength("%.0f" % V_MAX, font=font(15)), py0 - 8), "%.0f" % V_MAX, font=font(15), fill=LINE)
    d.text((px1 + 10, py0 - 8), "%.1f" % (D_MAX / 1e6), font=font(15), fill=ACCENT)
    pts_v = [(px0 + (px1 - px0) * r["t"] / 40.0, py1 - (py1 - py0) * min(r["speed"], V_MAX) / V_MAX) for r in rows[::3]]
    pts_d = [(px0 + (px1 - px0) * rows[i]["t"] / 40.0, py1 - (py1 - py0) * max(DRAG[i], 0.0) / D_MAX) for i in range(0, len(rows), 3)]
    d.line(pts_v, fill=LINE, width=3)
    d.line(pts_d, fill=ACCENT, width=3)
    for s in states:                                           # the moments that were actually solved
        x = px0 + (px1 - px0) * s["t"] / 40.0
        y = py1 - (py1 - py0) * max(s["dragN"], 0.0) / D_MAX
        d.ellipse((x - 4, y - 4, x + 4, y + 4), fill=ACCENT)
    # frames and labels of the vehicle-fixed views (the pictures themselves are laid in by ffmpeg, underneath)
    for name, (fx, fy) in zip(FIXED["names"], FIXED_AT):
        fw, fh = FIXED["width"], FIXED["height"]
        d.rectangle((fx - 2, fy - 2, fx + fw + 1, fy + fh + 1), outline=EDGE, width=2)
        d.text((fx + 2, fy - 30), FIXED_LABEL[name], font=font(18, True), fill=INK)
        tail = "기체 고정 시점 · 기수 →"
        d.text((fx + fw - d.textlength(tail, font=font(15)), fy - 27), tail, font=font(15), fill=MUTED)
    if MODE == "pressure":
        kx, ky, kr = COMPASS
        d.rounded_rectangle((kx - 100, ky - 106, kx + 100, ky + 84), 14, fill=PANEL)
        d.text((kx - d.textlength("상대풍 방향", font=font(17, True)) / 2, ky - 98), "상대풍 방향", font=font(17, True), fill=INK)
        d.ellipse((kx - kr, ky - kr + 6, kx + kr, ky + kr + 6), outline=DIM, width=2)
    # inset frame and the footnote
    if cine:
        ix, iy, iw, ih = INSET
        d.rectangle((ix - 3, iy - 3, ix + iw + 2, iy + ih + 2), outline=EDGE, width=2)
        d.rounded_rectangle((ix, iy - 40, ix + 250, iy - 8), 8, fill=PANEL)
        d.text((ix + 12, iy - 37), "연출 영상 (키프레임 애니메이션)", font=font(16), fill=MUTED)
    notes = ["궤적은 키프레임 연출값 · 각 시점의 자세와 속도로 정상 해석한 뒤 시간 보간",
             "엔진 플룸, 타워, 회전 속도 효과, 플랩 접힘은 포함하지 않음"]
    if JETS:
        notes[1] = "엔진 분사는 추력이 같은 상온 공기 제트로 대체 · 타워, 회전 속도 효과, 플랩 접힘은 포함하지 않음"
        if MODE in ("both", "speed", "cut3d"):
            notes.append("분사 제트 안쪽은 속력이 색 눈금 상한을 넘어 한 색으로 표시")
        if MODE == "temp":
            notes.append("회색은 분사 제트: 환산식이 맞지 않는 영역")
        if MODE in ("stream", "vortex"):
            notes.append("주황색 면은 분사 제트 (속력 %g m/s 등위면)" % scene["plumeIso"])
        d.text((716, 152), "엔진", font=font(17), fill=MUTED)
    if MODE == "stream":
        notes.insert(0, "스트림라인 위의 추적 입자는 그 자리 유속의 %g배속으로 이동 · 색은 속력" % scene["slow"])
    if MODE == "temp":
        notes.insert(0, "주변 공기 대비 온도 변화 · 전엔탈피 보존, 단열 벽, 프란틀 수 1을 가정해 속도장에서 환산 · 에너지 방정식은 풀지 않음")
    if MODE == "pfield":
        notes.insert(0, "세로 단면(플립 평면)과 기체 표면의 계기 압력")
    if MODE == "vortex":
        notes.insert(0, "Q 기준 등위면 · Q = %g /s² × (속력 ÷ %g m/s)² · 색은 속력 · 비스듬히 본 시점" % (scene["qIso"], scene["vRef"]))
    if MODE == "cut3d":
        stops = " s와 ".join("T+%g" % p for p in scene["pauses"])
        notes.insert(0, "단면 세 장은 기체에 고정 · %s s에서 시간을 멈추고 한 장씩 이동" % stops)
        kx, ky, kw, kh = CUTS_AT
        d.rounded_rectangle((kx, ky, kx + kw, ky + kh), 14, fill=PANEL)
        d.text((kx + 26, ky + 14), "단면 위치", font=font(18, True), fill=INK)
        tail = "색: 단면은 속력 · 기체는 표면 압력"
        d.text((kx + kw - 22 - d.textlength(tail, font=font(15)), ky + 17), tail, font=font(15), fill=MUTED)
    nx = (INSET[0] + INSET[2] + 28) if cine else 40
    nw = max(d.textlength(n, font=font(16)) for n in notes) + 36
    ny = H - 52 - 28 * len(notes)
    d.rounded_rectangle((nx, ny, nx + nw, H - 40), 10, fill=PANEL)            # stays left of the chart
    for j, n in enumerate(notes):
        d.text((nx + 18, ny + 8 + j * 28), n, font=font(16), fill=MUTED)
    return im, (px0, px1, py0, py1)


BASE, PLOT = static_layer()


def wind_arrow(d, r):
    """Direction in which the air moves past the vehicle, as seen in the main picture (ground down)."""
    kx, ky, kr = COMPASS
    ky += 6
    a = math.radians(r["noseDeg"])
    wx, _, wz = r["windBody"]
    sx = wx * math.sin(a) + wz * math.cos(a)                  # along the screen's right-hand direction
    sy = -(-wx * math.cos(a) + wz * math.sin(a))              # the screen's y runs downward
    n = math.hypot(sx, sy)
    if r["speed"] <= 1.0 or n < 1e-6:
        d.text((kx - d.textlength("–", font=font(26, True)) / 2, ky - 18), "–", font=font(26, True), fill=MUTED)
        return
    sx, sy = sx / n, sy / n
    L = kr - 12
    x0, y0, x1, y1 = kx - sx * L, ky - sy * L, kx + sx * L, ky + sy * L
    d.line((x0, y0, x1 - sx * 14, y1 - sy * 14), fill=INK, width=5)
    px, py = -sy, sx
    d.polygon([(x1, y1), (x1 - sx * 22 + px * 11, y1 - sy * 22 + py * 11), (x1 - sx * 22 - px * 11, y1 - sy * 22 - py * 11)], fill=INK)


def cut_panel(d, shot):
    """Where the three planes are; the one that is travelling is picked out."""
    kx, ky, kw, _ = CUTS_AT
    for j, (name, what, col) in enumerate(CUTS):
        y = ky + 52 + j * 36
        on = shot[4] == col - 1
        ink = ACCENT if on else INK
        if on:
            d.polygon([(kx + 12, y + 5), (kx + 12, y + 21), (kx + 22, y + 13)], fill=ACCENT)
        d.text((kx + 26, y), name, font=font(19, True), fill=ink)
        d.text((kx + 122, y + 3), what, font=font(15), fill=MUTED)
        value = "0 m" if abs(shot[col]) < 0.05 else "%+.1f m" % shot[col]
        d.text((kx + kw - 22 - d.textlength(value, font=font(20, True)), y - 1), value, font=font(20, True), fill=ink)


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


def overlay(n):
    shot = SHOTS[n] if SHOTS else None
    i = shot[0] if shot else n
    r = rows[i]
    im = BASE.copy()
    d = ImageDraw.Draw(im)
    if JETS:
        engines(d, r, 730, 194)
    d.text((66, 100), "T + %4.1f s" % r["t"], font=font(30, True), fill=ACCENT)
    d.text((250, 104), PHASE[r["phase"]], font=font(26, True), fill=INK)
    if shot:
        cut_panel(d, shot)
        if shot[4] >= 0:                                       # the clock stands still while a plane travels
            x = 250 + d.textlength(PHASE[r["phase"]], font=font(26, True)) + 26
            label = "시간 정지 · 단면 이동"
            d.rounded_rectangle((x, 102, x + d.textlength(label, font=font(20, True)) + 28, 140), 8, outline=ACCENT, width=2)
            d.text((x + 14, 106), label, font=font(20, True), fill=ACCENT)
    moving = r["speed"] > 1.0
    items = [("속력", "%.0f m/s" % r["speed"]), ("기수와 상대풍 사이 각", ("%.0f°" % r["aoaDeg"]) if moving and r["aoaDeg"] is not None else "–"),
             ("고도", "%.0f m" % r["alt"]), ("항력", "%.2f MN" % (DRAG[i] / 1e6))]
    x = 66
    for label, value in items:
        d.text((x, 152), label, font=font(17), fill=MUTED)
        d.text((x, 178), value, font=font(30, True), fill=INK)
        x += max(d.textlength(label, font=font(17)), d.textlength(value, font=font(30, True))) + 44
    if not moving:
        d.text((x, 186), "상대 유속 0", font=font(20), fill=MUTED)
    if MODE == "pressure":
        wind_arrow(d, r)
    px0, px1, py0, py1 = PLOT
    cx = px0 + (px1 - px0) * r["t"] / 40.0
    d.line((cx, py0 - 6, cx, py1), fill=(255, 255, 255, 230), width=2)
    return im


if TEST is not None:
    overlay(TEST).save(os.path.join(frames, "ov_test_%05d.png" % TEST))
    print("wrote test overlay", TEST)
    sys.exit(0)

ov_dir = os.path.join(frames, "ov")
os.makedirs(ov_dir, exist_ok=True)
for i in range(N):
    overlay(i).save(os.path.join(ov_dir, "ov_%05d.png" % i), compress_level=1)
print("overlays", N)

cmd = ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(frames, "traj_%05d.png"),
       "-framerate", str(FPS), "-i", os.path.join(ov_dir, "ov_%05d.png")]
graph = "[0:v]fps=%d[base];" % FPS
last, n_in = "base", 2
if cine:
    cmd += ["-framerate", str(FPS), "-i", os.path.join(cine, "p2_%05d.jpg")]
    graph += "[%d:v]scale=%d:%d[inset];[base][inset]overlay=%d:%d[b2];" % (n_in, INSET[2], INSET[3], INSET[0], INSET[1])
    last, n_in = "b2", n_in + 1
for name, (fx, fy) in zip(FIXED["names"], FIXED_AT):
    cmd += ["-framerate", str(FPS), "-i", os.path.join(frames, name + "_%05d.png")]
    graph += "[%s][%d:v]overlay=%d:%d[f%d];" % (last, n_in, fx, fy, n_in)
    last, n_in = "f%d" % n_in, n_in + 1
fade = 12
graph += ("[%s][1:v]overlay=format=auto,fade=t=in:s=0:n=%d,fade=t=out:s=%d:n=%d,scale=in_range=full:out_range=tv,format=yuv420p[v]"
          % (last, fade, N - fade, fade))
cmd += ["-frames:v", str(N), "-filter_complex", graph, "-map", "[v]", "-r", str(FPS), "-c:v", "libx264", "-preset", "slow", "-crf", "22",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", out]
subprocess.run(cmd, check=True)
print("wrote", out)
