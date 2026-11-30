# -*- coding: utf-8 -*-
"""Frames of the flow along the 40-second path, rendered with ParaView's pvpython.

  pvpython --force-offscreen-rendering cad/trajectory_movie.py <results case> <trajectory.json> <output folder>
           [preview [at=<s>,<s>,...]] [notracer] [mode=both|speed|pressure|stream|pfield|vortex|temp] [prange=<Pa>] [pscale=linear|sqrt]
           [forces=<trajectory_forces*.json>]

The results case (cad/trajectory_case.py collect) holds one steady solution per chosen moment of the path, all on
the same mesh; ParaView interpolates the fields linearly between them. The camera looks square onto the plane of the
flip and is rolled so that the ground is down: the vehicle is seen turning from belly-first to tail-first while the
air comes up at it.

  mode=both      speed on that plane, pressure on the hull, tracer dashes along streamlines (the first video)
  mode=speed     speed on the plane only; the hull is plain grey
  mode=pressure  pressure on the hull only, drawn larger and left of centre, plus two views fixed to the vehicle
                 (onto the belly and onto the back, nose to the right) written as belly_#####.png / back_#####.png
  mode=stream    streamlines from a sheet upwind of the vehicle, with tracer dashes coloured by the speed; grey hull
  mode=pfield    pressure on the plane of the flip and on the hull
  mode=vortex    an iso-surface of the Q criterion coloured by the speed, seen from an angle; grey hull. The level
                 follows the pace, Q_ISO * (speed / V_REF)^2, so that the same structures stay in view as the vehicle
                 slows down
  mode=temp      temperature relative to the surrounding air on the plane of the flip, worked out from the velocity
                 field: with adiabatic walls and Prandtl number 1 the total enthalpy cp*T + |U|^2/2 is the same
                 everywhere, so T - T_far = (U_far^2 - |U|^2) / (2 cp). An estimate, not a solved energy equation.
                 U_far is the far-field speed of the very field a frame shows (the two neighbouring solved states mixed
                 like the field itself), so the undisturbed air stays at zero between the solved moments; grey hull

  prange=5000    the hull colours span -prange .. +prange (gauge pressure in Pa)
  pscale=sqrt    colour follows the square root of the pressure, which spreads the small pressures after the flip
                 over more of the colour scale while the belly-flop still fits; linear is the default

A results case with engine jets (cad/trajectory_case.py ... jet; name its force table with forces=) is drawn the same
way, with three additions: the nozzle exits belong to the hull, the streamline and vortex pictures show the jets as
an orange iso-surface of the speed (PLUME_ISO), and the temperature picture greys the jets out, because the estimate
holds only for air that came in with the wind.

Only the 3D picture is rendered; cad/trajectory_overlay.py adds the readouts.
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
MODE = next((a.split("=")[1] for a in opts if a.startswith("mode=")), "both")
assert MODE in ("both", "speed", "pressure", "stream", "pfield", "vortex", "temp"), MODE
TRACER = MODE in ("both", "stream") and "notracer" not in opts   # `notracer` leaves the streamline dashes out
SLICE = MODE in ("both", "speed", "pfield", "temp")
HULL_P = MODE in ("both", "pressure", "pfield")                  # pressure on the hull; plain grey otherwise
WIDE = MODE == "stream"                                          # no plane in the way: streamlines on both sides of it
P_MAX = float(next((a.split("=")[1] for a in opts if a.startswith("prange=")), 5000.0))
P_SCALE = next((a.split("=")[1] for a in opts if a.startswith("pscale=")), "linear")
HERE = os.path.dirname(os.path.abspath(sys.argv[0]))
FORCES = os.path.abspath(next((a.split("=", 1)[1] for a in opts if a.startswith("forces=")),
                              os.path.join(HERE, "out", "cfd_result", "trajectory_forces.json")))
JETS = bool(json.load(open(FORCES)).get("jetThrust"))            # the case has blowing nozzles
assert P_SCALE in ("linear", "sqrt"), P_SCALE
os.makedirs(out_dir, exist_ok=True)

W, H = 1920, 1080
RHO = 1.2
SLOW, PERIOD, DASH = 0.25, 0.6, 0.22
SPEED_RANGE, P_RANGE = (0.0, 110.0), (-P_MAX, P_MAX)             # m/s, Pa (gauge)
# what the hull is coloured by: the gauge pressure itself, or sign(p)*sqrt(|p|/P_MAX) in -1 .. 1
P_ARRAY, P_FUNC, P_LUT = (("pPa", "%g*p" % RHO, P_RANGE) if P_SCALE == "linear" else
                          ("pMap", "%g*p/sqrt(abs(%g*p)*%g+1e-12)" % (RHO, RHO, P_MAX), (-1.0, 1.0)))
V_REF = 73.9                                                     # m/s, sets the spacing of the dashes
SEED_DIST, SEED_HALF_Y, SEED_HALF_L = 60.0, 11.0, 46.0
FOV = 30.0
CAM_DIST = 205.0 if MODE == "pressure" else 235.0                # 205 m: the turning hull clears the panels around it
SHIFT_PX = 220 if MODE == "pressure" else 0                      # the vehicle sits this far left of centre
SHIFT = SHIFT_PX * 2.0 * CAM_DIST * math.tan(math.radians(FOV / 2)) / H      # the same in metres
SV_W, SV_H, SV_SPAN = 560, 220, 60.0                             # vehicle-fixed views: pixels, metres across
BG = [0.035, 0.05, 0.065]
# J/(kg K); K relative to the surrounding air. With jets the scale reaches down to the fastest air the wind alone
# produces (about -3.4 K), and everything below it is jet and drawn grey.
CP_AIR, T_RANGE = 1004.7, ((-3.5, 2.8) if JETS else (-1.5, 2.8))
PLUME_ISO, PLUME_RGB = 250.0, [1.0, 0.6, 0.2]                    # m/s: the surface that stands for a jet, and its colour
Q_ISO, Q_MIN_SPEED = 12.0, 3.0                                   # 1/s^2 at V_REF; no iso-surface below this pace (m/s)
Q_BOX = (70.0, 30.0, 70.0)                                       # m: half the box the iso-surface is kept to
VORTEX_AZ, VORTEX_EL, VORTEX_DIST = -32.0, 18.0, 165.0           # degrees off the side view, above the horizon; m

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


def plain_view(size):
    v = CreateView("RenderView")
    v.ViewSize = size
    v.UseColorPaletteForBackground = 0
    v.BackgroundColorMode = "Single Color"
    v.Background = BG
    v.OrientationAxesVisibility = 0
    return v


rv, vol = reader(["internalMesh"])
rs, hull_i = reader(["patch/ship"] + (["patch/nozzle%d" % i for i in range(3)] if JETS else []))
print("result times:", list(rv.TimestepValues), "mode", MODE)

view = plain_view([W, H])
view.CameraViewAngle = FOV

lut_u = GetColorTransferFunction("U"); lut_u.ApplyPreset("Viridis (matplotlib)", True)
lut_u.AutomaticRescaleRangeMode = "Never"; lut_u.RescaleTransferFunction(*SPEED_RANGE)
lut_p = GetColorTransferFunction(P_ARRAY); lut_p.ApplyPreset("Cool to Warm", True)
lut_p.AutomaticRescaleRangeMode = "Never"; lut_p.RescaleTransferFunction(*P_LUT)

# speed on the plane of the flip (y = 0)
if SLICE:
    mid = Slice(Input=vol); mid.SliceType = "Plane"; mid.SliceType.Origin = [0, 0, 0]; mid.SliceType.Normal = [0, 1, 0]
    if MODE == "temp":
        lut_t = GetColorTransferFunction("dT"); lut_t.ApplyPreset("Inferno (matplotlib)", True)
        lut_t.AutomaticRescaleRangeMode = "Never"; lut_t.RescaleTransferFunction(*T_RANGE)
        mid_t = Calculator(Input=mid); mid_t.AttributeType = "Point Data"; mid_t.ResultArrayName = "dT"
        mid_t.Function = "(%.4f - mag(U)*mag(U))/%.1f" % (V_REF ** 2, 2 * CP_AIR)
        mid_rep = Show(mid_t, view); ColorBy(mid_rep, ("POINTS", "dT")); lut_t.RescaleTransferFunction(*T_RANGE)
        if JETS:
            lut_t.UseBelowRangeColor = 1; lut_t.BelowRangeColor = [0.42, 0.45, 0.48]
    elif MODE == "pfield":
        mid_p = Calculator(Input=mid); mid_p.AttributeType = "Point Data"; mid_p.ResultArrayName = P_ARRAY; mid_p.Function = P_FUNC
        mid_rep = Show(mid_p, view); ColorBy(mid_rep, ("POINTS", P_ARRAY)); lut_p.RescaleTransferFunction(*P_LUT)
    else:
        mid_rep = Show(mid, view); ColorBy(mid_rep, ("POINTS", "U", "Magnitude")); lut_u.RescaleTransferFunction(*SPEED_RANGE)
    mid_rep.SetScalarBarVisibility(view, False); mid_rep.Ambient = 0.9; mid_rep.Diffuse = 0.1

# the hull: gauge pressure, or plain grey when only the speed is asked for
hull = Calculator(Input=ExtractSurface(Input=hull_i)); hull.AttributeType = "Point Data"; hull.ResultArrayName = P_ARRAY; hull.Function = P_FUNC


def show_hull(v):
    rep = Show(hull, v)
    if not HULL_P:
        rep.ColorArrayName = [None, ""]
        rep.DiffuseColor = [0.80, 0.82, 0.85]; rep.AmbientColor = [0.80, 0.82, 0.85]
    else:
        ColorBy(rep, ("POINTS", P_ARRAY)); lut_p.RescaleTransferFunction(*P_LUT)
        rep.SetScalarBarVisibility(v, False)
    rep.Ambient = 0.45; rep.Specular = 0.15
    return rep


hull_rep = show_hull(view)

# views fixed to the vehicle, parallel projection, nose (+z) to the right: onto the belly (+x) and onto the back (-x)
fixed = []
if MODE == "pressure":
    for name, side, up in (("belly", 1.0, [0, -1, 0]), ("back", -1.0, [0, 1, 0])):
        v = plain_view([SV_W, SV_H])
        show_hull(v)
        v.CameraParallelProjection = 1
        v.CameraFocalPoint = [0, 0, 0]
        v.CameraPosition = [side * 150.0, 0, 0]
        v.CameraViewUp = up
        v.CameraParallelScale = SV_SPAN * SV_H / SV_W / 2.0          # half the height of the picture in metres
        fixed.append((name, v))
    hull.UpdatePipeline(0.0)
    print("hull bounds:", [round(b, 2) for b in hull.GetDataInformation().GetBounds()])

# tracer dashes on streamlines started from a sheet upwind of the vehicle
# The sheet lies on the camera side of the y = 0 plane, which hides everything behind it. It has to sit in the flow
# before the first Show: an empty tracer leaves the representation without arrays and the colouring calls fail.
if TRACER:
    Y_FAR = SEED_HALF_Y if WIDE else -0.5
    seed = Plane(); seed.XResolution = 6 if WIDE else 3; seed.YResolution = 46
    seed.Origin = [SEED_DIST, -SEED_HALF_Y, -SEED_HALF_L]; seed.Point1 = [SEED_DIST, Y_FAR, -SEED_HALF_L]
    seed.Point2 = [SEED_DIST, -SEED_HALF_Y, SEED_HALF_L]
    tracer = StreamTracerWithCustomSource(Input=vol, SeedSource=seed)
    tracer.Vectors = ["POINTS", "U"]; tracer.IntegrationDirection = "FORWARD"; tracer.IntegratorType = "Runge-Kutta 4-5"
    tracer.MaximumStreamlineLength = 330.0; tracer.MaximumSteps = 5000
    ids = CellDatatoPointData(Input=tracer); ids.PassCellData = 0
    segs = Triangulate(Input=ExtractSurface(Input=ids))
    phase = Calculator(Input=segs); phase.AttributeType = "Point Data"; phase.ResultArrayName = "ph"; phase.Function = "0*IntegrationTime"
    dash = Threshold(Input=phase); dash.Scalars = ["POINTS", "ph"]; dash.ThresholdMethod = "Between"
    dash.LowerThreshold = 0.0; dash.UpperThreshold = DASH; dash.AllScalars = 1
    if WIDE:
        # the whole streamlines, faint, under dashes that carry the colour of the speed
        faint_rep = Show(ExtractSurface(Input=tracer), view); faint_rep.ColorArrayName = [None, ""]
        faint_rep.DiffuseColor = [0.55, 0.68, 0.78]; faint_rep.AmbientColor = [0.55, 0.68, 0.78]; faint_rep.Ambient = 0.8
        faint_rep.Opacity = 0.2; faint_rep.LineWidth = 1.0
        dash_rep = Show(dash, view); ColorBy(dash_rep, ("POINTS", "U", "Magnitude")); lut_u.RescaleTransferFunction(*SPEED_RANGE)
        dash_rep.SetScalarBarVisibility(view, False); dash_rep.Ambient = 0.6
        dash_rep.RenderLinesAsTubes = 1; dash_rep.LineWidth = 3.0
    else:
        dash_rep = Show(dash, view); dash_rep.ColorArrayName = [None, ""]
        dash_rep.DiffuseColor = [1, 1, 1]; dash_rep.AmbientColor = [1, 1, 1]; dash_rep.Ambient = 0.9
        dash_rep.RenderLinesAsTubes = 1; dash_rep.LineWidth = 2.6; dash_rep.Opacity = 0.92

# the jets themselves, where the picture has no plane to show them
if JETS and MODE in ("stream", "vortex"):
    spd = Calculator(Input=vol); spd.AttributeType = "Point Data"; spd.ResultArrayName = "speed"; spd.Function = "mag(U)"
    plume = Contour(Input=spd); plume.ContourBy = ["POINTS", "speed"]; plume.Isosurfaces = [PLUME_ISO]
    plume_rep = Show(plume, view); plume_rep.ColorArrayName = [None, ""]
    plume_rep.DiffuseColor = PLUME_RGB; plume_rep.AmbientColor = PLUME_RGB; plume_rep.Ambient = 0.55; plume_rep.Specular = 0.1

# vortices: Q is worked out on each solved state, ahead of the interpolation in time, so that it is computed once per
# state and not once per frame
if MODE == "vortex":
    rq = OpenFOAMReader(FileName=foam); rq.CaseType = "Reconstructed Case"; rq.SkipZeroTime = 0
    rq.UpdatePipelineInformation(); rq.MeshRegions = ["internalMesh"]; rq.CellArrays = ["U"]
    grad = GradientOfUnstructuredDataSet(Input=MergeBlocks(Input=rq)); grad.ScalarArray = ["POINTS", "U"]
    grad.ComputeGradient = 0; grad.ComputeQCriterion = 1; grad.QCriterionArrayName = "Q"
    qbox = Clip(Input=grad); qbox.ClipType = "Box"
    qbox.ClipType.Position = [-Q_BOX[0], -Q_BOX[1], -Q_BOX[2]]; qbox.ClipType.Length = [2 * Q_BOX[0], 2 * Q_BOX[1], 2 * Q_BOX[2]]
    qiso = Contour(Input=TemporalInterpolator(Input=qbox)); qiso.ContourBy = ["POINTS", "Q"]; qiso.Isosurfaces = [Q_ISO]
    q_rep = Show(qiso, view); ColorBy(q_rep, ("POINTS", "U", "Magnitude")); lut_u.RescaleTransferFunction(*SPEED_RANGE)
    q_rep.SetScalarBarVisibility(view, False); q_rep.Specular = 0.2; q_rep.Ambient = 0.25


def far_speed2(t):
    """Square of the far-field speed of the field shown at time t: the inflow of the two solved states around t, mixed
    the way the interpolation mixes the fields."""
    ts = FAR_T
    if t <= ts[0]:
        w = FAR_W[0]
    elif t >= ts[-1]:
        w = FAR_W[-1]
    else:
        k = max(j for j in range(len(ts) - 1) if ts[j] <= t)
        f = (t - ts[k]) / (ts[k + 1] - ts[k])
        w = [FAR_W[k][c] + (FAR_W[k + 1][c] - FAR_W[k][c]) * f for c in range(3)]
    return w[0] ** 2 + w[1] ** 2 + w[2] ** 2


def set_frame(i, last_wind):
    row = rows[i]
    t = row["t"]
    a = math.radians(row["noseDeg"])
    u = row["windBody"]
    v = math.sqrt(u[0] ** 2 + u[2] ** 2)
    wind = (u[0] / v, u[2] / v) if v > 1.0 else last_wind            # unit vector in (x, z)
    view.ViewTime = t
    if MODE == "temp":
        mid_t.Function = "(%.4f - mag(U)*mag(U))/%.1f" % (far_speed2(t), 2 * CP_AIR)
    for _, fv in fixed:
        fv.ViewTime = t
    if TRACER:
        # seed sheet: across the wind, SEED_DIST upwind of the vehicle
        cx, cz = -wind[0] * SEED_DIST, -wind[1] * SEED_DIST
        ex, ez = -wind[1], wind[0]                                    # in-plane direction across the wind
        o = [cx - ex * SEED_HALF_L, -SEED_HALF_Y, cz - ez * SEED_HALF_L]
        seed.Origin = o
        seed.Point1 = [o[0], Y_FAR, o[2]]
        seed.Point2 = [cx + ex * SEED_HALF_L, -SEED_HALF_Y, cz + ez * SEED_HALF_L]
        # Dash position counted as distance travelled, not as time: the wind changes along the path, and a phase in
        # time would make the dashes lag and then run backwards as the vehicle slows. They advance at SLOW times the
        # far-field speed and keep their length.
        x = "(abs(IntegrationTime)*%.6f + SeedIds*0.61803 + 1000 - %.5f)" % (v / SPACING, SLOW * DIST[i] / SPACING)
        phase.Function = "%s - floor(%s)" % (x, x)
        dash_rep.Visibility = 1 if v > 1.0 else 0
        if WIDE:
            faint_rep.Visibility = dash_rep.Visibility
    if MODE == "vortex":
        qiso.Isosurfaces = [Q_ISO * (max(v, Q_MIN_SPEED) / V_REF) ** 2]
        q_rep.Visibility = 1 if v > Q_MIN_SPEED else 0
        # seen from an angle, ground down: right, up, and away from the side-view camera in the vehicle's own axes
        R, U, D = (math.sin(a), 0.0, math.cos(a)), (-math.cos(a), 0.0, math.sin(a)), (0.0, 1.0, 0.0)
        az, el = math.radians(VORTEX_AZ), math.radians(VORTEX_EL)
        c = [math.cos(el) * (-math.cos(az) * D[k] + math.sin(az) * R[k]) + math.sin(el) * U[k] for k in range(3)]
        view.CameraFocalPoint = [0.0, 0.0, 0.0]
        view.CameraPosition = [VORTEX_DIST * c[k] for k in range(3)]
        view.CameraViewUp = list(U)
        return wind
    # camera square onto the plane of the flip, rolled so that the ground is down and the scene's +x is to the right;
    # the screen's right-hand direction is (sin a, 0, cos a), and moving the camera along it puts the vehicle left
    fx, fz = SHIFT * math.sin(a), SHIFT * math.cos(a)
    view.CameraFocalPoint = [fx, 0, fz]
    view.CameraPosition = [fx, -CAM_DIST, fz]
    view.CameraViewUp = [-math.cos(a), 0.0, math.sin(a)]
    return wind


rows = traj["rows"][:-1]                                              # 1200 frames at 30 per second
if MODE == "temp":
    # inflow of every time folder of the results case: the solved states, 0.5 = the copy of the first one, and the
    # folders without wind once the vehicle hangs from the arms
    solved = dict((round(s["t"], 3), s["windBody"]) for s in json.load(open(FORCES))["states"])
    FAR_T = sorted(float(x) for x in rv.TimestepValues)
    FAR_W = [solved.get(0.0 if abs(x - 0.5) < 1e-6 else round(x, 3), [0.0, 0.0, 0.0]) for x in FAR_T]
    print("far-field speed per time folder:", [(x, round(sum(c * c for c in w) ** 0.5, 2)) for x, w in zip(FAR_T, FAR_W)])
SPACING = PERIOD * V_REF                                              # m between dashes on a streamline in the free stream
DIST = [0.0]
for r in rows[:-1]:
    DIST.append(DIST[-1] + r["speed"] / traj["fps"])
json.dump({"width": W, "height": H, "speedRange": SPEED_RANGE, "pRange": P_RANGE, "slow": SLOW, "frames": len(rows),
           "mode": MODE, "tracer": TRACER, "pScale": P_SCALE, "qIso": Q_ISO, "vRef": V_REF, "tRange": T_RANGE, "forces": FORCES, "jets": JETS, "plumeIso": PLUME_ISO, "shiftPx": SHIFT_PX, "pxPerM": SHIFT_PX / SHIFT if SHIFT else None,
           "fixed": {"names": [n for n, _ in fixed], "width": SV_W, "height": SV_H}},
          open(os.path.join(out_dir, "traj_scene.json"), "w"))
AT = [float(x) for x in next((o.split("=")[1] for o in opts if o.startswith("at=")), "2,13,15,16,17,18,22,26").split(",")]   # s, for `preview`
todo = [int(round(t * traj["fps"])) for t in AT] if PREVIEW else range(len(rows))
wind = (-1.0, 0.0)
t0 = time.time()
for n, i in enumerate(todo):
    wind = set_frame(i, wind)
    SaveScreenshot(os.path.join(out_dir, ("tp_%04d.png" if PREVIEW else "traj_%05d.png") % i), view, ImageResolution=[W, H])
    for name, fv in fixed:
        SaveScreenshot(os.path.join(out_dir, (("tp_%s_" % name) + "%04d.png" if PREVIEW else name + "_%05d.png") % i), fv,
                       ImageResolution=[SV_W, SV_H])
    if n in (0, 5, 20) or (n and n % 150 == 0):
        print("frame", i, "elapsed %.0f s" % (time.time() - t0)); sys.stdout.flush()
print("rendered", len(todo), "frames in %.0f s" % (time.time() - t0))
