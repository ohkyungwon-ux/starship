# -*- coding: utf-8 -*-
"""Frames of the three cut planes seen in perspective, along the 40-second path (ParaView's pvpython).

  pvpython --force-offscreen-rendering cad/trajectory_cut3d.py <results case> <trajectory.json> <output folder>
           [preview] [prange=<Pa>] [pauses=<s>,<s>] [forces=<trajectory_forces*.json>]

Three planes fixed to the vehicle are drawn together, coloured by the air speed, with the gauge pressure on the hull:
  y = 0   the plane of the flip                     ("세로 단면")
  z = 0   across the body, half-way along it        ("가로 단면")
  x = 0   through the body axis and the wing span   ("배면 단면")
They are cut off at a box around the vehicle. The picture is ground-referenced like the other trajectory videos (the
vehicle turns, the ground is down); the camera drifts between a few set directions (CAM_KEYS).

At the moments in PAUSES the time stands still and each plane in turn travels through the box and back, so the whole
volume is seen once in belly-flop and once in the middle of the flip.

Only the 3D picture is rendered (traj_#####.png, traj_scene.json); cad/trajectory_overlay.py adds the readouts.
"""
import json
import math
import os
import sys
import time

from paraview.simple import *  # noqa: F401,F403

case_dir = os.path.abspath(sys.argv[1])
traj = json.load(open(sys.argv[2]))
out_dir = os.path.abspath(sys.argv[3])
opts = sys.argv[4:]
PREVIEW = "preview" in opts
P_MAX = float(next((a.split("=")[1] for a in opts if a.startswith("prange=")), 3000.0))
FORCES = next((os.path.abspath(a.split("=", 1)[1]) for a in opts if a.startswith("forces=")), None)     # only passed on to the overlay
JETS = bool(FORCES and json.load(open(FORCES)).get("jetThrust"))
os.makedirs(out_dir, exist_ok=True)

W, H = 1920, 1080
RHO = 1.2
SPEED_RANGE = (0.0, 110.0)                                       # m/s
BOX = (60.0, 36.0, 60.0)                                         # m: half the size of the box in x, y, z
SWEEP = (("y", 1, 30.0), ("z", 2, 50.0), ("x", 0, 50.0))         # the order the planes travel in, axis, how far (m)
PAUSES = tuple(float(x) for x in next((a.split("=")[1] for a in opts if a.startswith("pauses=")), "10,15").split(","))   # s on the path
SWEEP_S = 4.0                                                    # s per plane
FOV, CAM_DIST = 30.0, 330.0
# Camera direction at moments of the path: seconds, degrees away from the side view, degrees above the horizon. A pause
# has two entries, for its first and last frame. The camera stays on the side the vehicle comes from: during the flip
# the air leaves the vehicle that way, and from the other side the plane across the flip would hide the wake. At the
# pause in mid-flip it looks down more steeply, because from lower down the plane across the body is seen edge-on and
# its travel would not show.
CAM_KEYS = ((0.0, -52.0, 25.0), (PAUSES[0], -46.0, 27.0), (PAUSES[0], -38.0, 27.0), (PAUSES[1], -10.0, 46.0), (PAUSES[1], -14.0, 44.0),
            (18.0, -30.0, 30.0), (24.0, -42.0, 25.0), (40.0, -52.0, 25.0))
CAM_SMOOTH = 24                                                  # frames: half-width of the running mean over the camera path
SHIFT_PX = (95, 28)                                              # the box sits this far right of and below the centre
BG = [0.035, 0.05, 0.065]

paraview.simple._DisableFirstRenderCameraReset()
foam = os.path.join(case_dir, "case.foam")
open(foam, "a").close()


def reader(regions):
    r = OpenFOAMReader(FileName=foam)
    r.CaseType = "Reconstructed Case"
    r.SkipZeroTime = 0
    r.UpdatePipelineInformation()
    r.MeshRegions = regions
    r.CellArrays = ["U", "p"]
    return r, TemporalInterpolator(Input=MergeBlocks(Input=r))


rv, vol = reader(["internalMesh"])
rs, hull_i = reader(["patch/ship"] + (["patch/nozzle%d" % i for i in range(3)] if JETS else []))
print("result times:", list(rv.TimestepValues))

view = CreateView("RenderView")
view.ViewSize = [W, H]
view.UseColorPaletteForBackground = 0
view.BackgroundColorMode = "Single Color"
view.Background = BG
view.OrientationAxesVisibility = 0
view.CameraViewAngle = FOV

lut_u = GetColorTransferFunction("U"); lut_u.ApplyPreset("Viridis (matplotlib)", True)
lut_u.AutomaticRescaleRangeMode = "Never"; lut_u.RescaleTransferFunction(*SPEED_RANGE)
lut_p = GetColorTransferFunction("pMap"); lut_p.ApplyPreset("Cool to Warm", True)
lut_p.AutomaticRescaleRangeMode = "Never"; lut_p.RescaleTransferFunction(-1.0, 1.0)

# the three planes, each cut off at the box
NORMAL = ([1, 0, 0], [0, 1, 0], [0, 0, 1])
cuts, frames_src = [], []
for ax in range(3):
    s = Slice(Input=vol); s.SliceType = "Plane"; s.SliceType.Origin = [0, 0, 0]; s.SliceType.Normal = NORMAL[ax]
    c = Clip(Input=s); c.ClipType = "Box"
    c.ClipType.Position = [-BOX[0], -BOX[1], -BOX[2]]; c.ClipType.Length = [2 * BOX[0], 2 * BOX[1], 2 * BOX[2]]
    c.Invert = 1; c.Exact = 1
    rep = Show(c, view); ColorBy(rep, ("POINTS", "U", "Magnitude")); lut_u.RescaleTransferFunction(*SPEED_RANGE)
    rep.SetScalarBarVisibility(view, False); rep.Ambient = 0.88; rep.Diffuse = 0.12; rep.Specular = 0.0
    cuts.append(s)
    # its outline: a one-cell plane drawn as wireframe
    f = Plane(); f.XResolution = 1; f.YResolution = 1
    fr = Show(f, view); fr.SetRepresentationType("Wireframe"); fr.ColorArrayName = [None, ""]
    fr.AmbientColor = [0.86, 0.89, 0.92]; fr.DiffuseColor = [0.86, 0.89, 0.92]; fr.Ambient = 1.0; fr.Diffuse = 0.0
    fr.LineWidth = 1.8; fr.RenderLinesAsTubes = 1
    frames_src.append(f)

# the lines along which two planes meet
cross = []
for ax in range(3):
    ln = Line(); ln.Resolution = 1
    lr = Show(ln, view); lr.ColorArrayName = [None, ""]
    # as tubes: a plain line lying in two planes at once comes out dashed, and the dashes crawl as the camera moves
    lr.AmbientColor = [0.86, 0.89, 0.92]; lr.DiffuseColor = [0.86, 0.89, 0.92]; lr.Ambient = 1.0; lr.Diffuse = 0.0
    lr.LineWidth = 1.5; lr.RenderLinesAsTubes = 1
    cross.append(ln)

# the hull: sign(p)*sqrt(|p|/P_MAX), the square-root scale of the pressure video
hull = Calculator(Input=ExtractSurface(Input=hull_i)); hull.AttributeType = "Point Data"; hull.ResultArrayName = "pMap"
hull.Function = "%g*p/sqrt(abs(%g*p)*%g+1e-12)" % (RHO, RHO, P_MAX)
hull_rep = Show(hull, view); ColorBy(hull_rep, ("POINTS", "pMap")); lut_p.RescaleTransferFunction(-1.0, 1.0)
hull_rep.SetScalarBarVisibility(view, False); hull_rep.Ambient = 0.45; hull_rep.Specular = 0.15


def place(pos):
    """Planes at pos = (x, y, z), with their outlines and the lines where they meet."""
    bx, by, bz = BOX
    x, y, z = pos
    cuts[0].SliceType.Origin = [x, 0, 0]
    cuts[1].SliceType.Origin = [0, y, 0]
    cuts[2].SliceType.Origin = [0, 0, z]
    f = frames_src[0]; f.Origin = [x, -by, -bz]; f.Point1 = [x, by, -bz]; f.Point2 = [x, -by, bz]
    f = frames_src[1]; f.Origin = [-bx, y, -bz]; f.Point1 = [bx, y, -bz]; f.Point2 = [-bx, y, bz]
    f = frames_src[2]; f.Origin = [-bx, -by, z]; f.Point1 = [bx, -by, z]; f.Point2 = [-bx, by, z]
    cross[0].Point1 = [-bx, y, z]; cross[0].Point2 = [bx, y, z]
    cross[1].Point1 = [x, -by, z]; cross[1].Point2 = [x, by, z]
    cross[2].Point1 = [x, y, -bz]; cross[2].Point2 = [x, y, bz]


rows = traj["rows"][:-1]
FPS = traj["fps"]
M_PER_PX = 2.0 * CAM_DIST * math.tan(math.radians(FOV / 2)) / H        # at the distance of the vehicle

# what every frame shows: row of the path, plane positions (x, y, z), the plane that is travelling (-1: none)
shots = []
for i, row in enumerate(rows):
    shots.append([i, 0.0, 0.0, 0.0, -1])
    if any(abs(row["t"] - p) < 0.5 / FPS for p in PAUSES):
        n = int(round(SWEEP_S * FPS))
        for _, ax, amp in SWEEP:
            for j in range(1, n + 1):
                s = j / float(n)
                e = s * s * (3.0 - 2.0 * s)                     # eased: out to +amp, back through the middle to -amp, home
                pos = [0.0, 0.0, 0.0]
                pos[ax] = round(amp * math.sin(2.0 * math.pi * e), 3)
                shots.append([i] + pos + [ax])
N = len(shots)


def camera_path():
    """Azimuth and elevation for every frame: straight between the keys, then smoothed twice."""
    at, seen = [], {}
    for t, az, el in CAM_KEYS:
        hit = [n for n, sh in enumerate(shots) if abs(rows[sh[0]]["t"] - t) < 0.5 / FPS]
        if not hit:
            n = N - 1                                           # the path's last row is one frame short of 40 s
        else:
            n = hit[-1] if t in seen else hit[0]                # second entry for a moment: the end of its pause
        seen[t] = True
        at.append((n, az, el))
    out = []
    for col in (1, 2):
        v = []
        for n in range(N):
            k = max(j for j in range(len(at) - 1) if at[j][0] <= n)
            a, b = at[k], at[k + 1]
            v.append(a[col] + (b[col] - a[col]) * (n - a[0]) / float(max(1, b[0] - a[0])))
        for _ in range(2):
            v = [sum(v[min(N - 1, max(0, m))] for m in range(n - CAM_SMOOTH, n + CAM_SMOOTH + 1)) / (2.0 * CAM_SMOOTH + 1)
                 for n in range(N)]
        out.append(v)
    return out


AZ, EL = camera_path()


def set_frame(n):
    i, x, y, z, _ = shots[n]
    row = rows[i]
    a = math.radians(row["noseDeg"])
    view.ViewTime = row["t"]
    place((x, y, z))
    # ground-referenced axes written in the vehicle's own: right, up, and away from the side-view camera
    R, U, D = (math.sin(a), 0.0, math.cos(a)), (-math.cos(a), 0.0, math.sin(a)), (0.0, 1.0, 0.0)
    az, el = math.radians(AZ[n]), math.radians(EL[n])
    c = [math.cos(el) * (-math.cos(az) * D[k] + math.sin(az) * R[k]) + math.sin(el) * U[k] for k in range(3)]
    # the picture's own right and up, to put the box off-centre: the readouts take the upper left of the frame
    right = [-math.sin(az) * D[k] - math.cos(az) * R[k] for k in range(3)]
    right = [-v for v in right]
    up = [c[(k + 1) % 3] * right[(k + 2) % 3] - c[(k + 2) % 3] * right[(k + 1) % 3] for k in range(3)]
    foc = [-SHIFT_PX[0] * M_PER_PX * right[k] + SHIFT_PX[1] * M_PER_PX * up[k] for k in range(3)]
    view.CameraFocalPoint = foc
    view.CameraPosition = [foc[k] + CAM_DIST * c[k] for k in range(3)]
    view.CameraViewUp = list(U)
    return math.degrees(az)


json.dump({"width": W, "height": H, "speedRange": SPEED_RANGE, "pRange": (-P_MAX, P_MAX), "frames": N, "mode": "cut3d",
           "tracer": False, "pScale": "sqrt", "forces": FORCES, "jets": JETS, "box": BOX, "shots": shots, "pauses": PAUSES, "sweepSeconds": SWEEP_S},
          open(os.path.join(out_dir, "traj_scene.json"), "w"))
print("frames:", N, "of which path", len(rows))

if PREVIEW:
    want = []
    for t in (2.0, 13.0, 16.0, 18.0, 22.0):
        want.append(next(n for n, s in enumerate(shots) if s[4] == -1 and abs(rows[s[0]]["t"] - t) < 1e-6))
    first = {}
    for n, s in enumerate(shots):
        if s[4] >= 0:
            first.setdefault((s[0], s[4]), n)
    for (i, ax), n in sorted(first.items()):
        want += [n + int(SWEEP_S * FPS * 0.21), n + int(SWEEP_S * FPS * 0.79)]
    todo = sorted(set(want))
else:
    todo = range(N)
t0 = time.time()
for k, n in enumerate(todo):
    az = set_frame(n)
    SaveScreenshot(os.path.join(out_dir, ("tp_%05d.png" if PREVIEW else "traj_%05d.png") % n), view, ImageResolution=[W, H])
    if k in (0, 5, 20) or (k and k % 150 == 0):
        print("frame", n, "az %.1f el %.1f" % (az, EL[n]), "elapsed %.0f s" % (time.time() - t0)); sys.stdout.flush()
print("rendered", len(todo), "frames in %.0f s" % (time.time() - t0))
