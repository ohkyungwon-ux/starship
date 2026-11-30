# -*- coding: utf-8 -*-
"""Frames for the flow video, rendered with ParaView's pvpython from an OpenFOAM result.

  pvpython --force-offscreen-rendering cad/cfd_movie.py <case folder> <output folder> [preview] [scene=a,b,...]

The result is a steady-state solution, so nothing in the field itself changes with time. What moves in the video are
tracer dashes carried along the streamlines at the local flow speed (shown slowed down), a slice plane swept along
the vehicle, and the camera.

The view is turned so that the relative wind blows up the screen: the vehicle lies belly-down and the air streams past
it from below, as in the belly-flop. In the model's axes the wind goes along -X and the nose points along +Z.

Only the 3D picture is rendered here. Titles and colour bars are added afterwards (cad/cfd_movie_overlay.py), which
reads the scene list this script writes to <output folder>/scenes.json.
`preview` renders one frame from the middle of every scene instead of all of them.
"""
import json
import math
import os
import sys

from paraview.simple import *  # noqa: F401,F403

case_dir = os.path.abspath(sys.argv[1])
out_dir = os.path.abspath(sys.argv[2])
PREVIEW = "preview" in sys.argv[3:]
ONLY = [a.split("=", 1)[1].split(",") for a in sys.argv[3:] if a.startswith("scene=")]
ONLY = ONLY[0] if ONLY else None
os.makedirs(out_dir, exist_ok=True)

W, H, FPS = 1920, 1080, 30
U_INF, T_INF, P_INF, R_AIR = 71.0, 293.0, 101325.0, 287.06
SLOW = 0.25                      # tracer dashes move at this fraction of real time
PERIOD, DASH = 0.6, 0.22         # s between dashes on a streamline, and the fraction of that a dash occupies
RANGES = {"U": (0.0, 100.0), "Cp": (-1.5, 1.5), "T": (T_INF - 1.5, T_INF + 2.6)}
Q_ISO = 30.0

paraview.simple._DisableFirstRenderCameraReset()
foam = os.path.join(case_dir, "case.foam")
open(foam, "a").close()


def reader(regions):
    r = OpenFOAMReader(FileName=foam)
    r.CaseType = "Reconstructed Case"
    r.UpdatePipelineInformation()
    r.MeshRegions = regions
    r.CellArrays = [a for a in ("U", "p", "T") if a in r.CellArrays.Available]
    t = max(r.TimestepValues)
    m = MergeBlocks(Input=r)
    m.UpdatePipeline(t)
    return r, m, t


rv, vol_raw, TIME = reader(["internalMesh"])
rs, hull_raw, _ = reader(["patch/ship"])
THERMAL = "T" in rv.CellArrays
CELLS = vol_raw.GetDataInformation().GetNumberOfCells()
print("time", TIME, "thermal", THERMAL, "cells", CELLS)

# pressure coefficient: the isothermal solver carries p / rho, the thermal one absolute pressure
q_inf = 0.5 * U_INF ** 2 * (P_INF / (R_AIR * T_INF) if THERMAL else 1.0)
cp_expr = "(p - %.1f) / %.4f" % (P_INF, q_inf) if THERMAL else "p / %.4f" % q_inf


# Temperature. When the result carries no T (isothermal solver), it is derived from the velocity field: with adiabatic
# walls and Prandtl number 1 the total enthalpy cp*T + |U|^2/2 is the same everywhere, so
#   T = T_inf + (U_inf^2 - |U|^2) / (2 cp).
# This is an estimate from the flow field, not a solved energy equation.
CP_AIR = 1004.7
DERIVED_T = not THERMAL
t_expr = "%.2f + (%.3f - mag(U)*mag(U)) / %.1f" % (T_INF, U_INF ** 2, 2 * CP_AIR)


def with_cp(src):
    c = Calculator(Input=src); c.AttributeType = "Point Data"; c.ResultArrayName = "Cp"; c.Function = cp_expr
    if DERIVED_T:
        c = Calculator(Input=c); c.AttributeType = "Point Data"; c.ResultArrayName = "T"; c.Function = t_expr
    return c


vol = with_cp(vol_raw)

view = GetActiveViewOrCreate("RenderView")
view.ViewSize = [W, H]
view.UseColorPaletteForBackground = 0
view.BackgroundColorMode = "Single Color"
view.Background = [0.035, 0.05, 0.065]
view.OrientationAxesVisibility = 0
view.CameraViewAngle = 30
view.CameraParallelProjection = 0

lut_u = GetColorTransferFunction("U"); lut_u.ApplyPreset("Viridis (matplotlib)", True)
lut_cp = GetColorTransferFunction("Cp"); lut_cp.ApplyPreset("Cool to Warm", True)
lut_t = GetColorTransferFunction("T"); lut_t.ApplyPreset("Inferno (matplotlib)", True)
for lut, key in ((lut_u, "U"), (lut_cp, "Cp"), (lut_t, "T")):
    lut.AutomaticRescaleRangeMode = "Never"
    lut.RescaleTransferFunction(*RANGES[key])

ALL = []


def show(src, colour_by=None, **props):
    """One representation per source: every differently coloured copy needs its own filter object."""
    rep = Show(src, view)
    if colour_by == "U":
        ColorBy(rep, ("POINTS", "U", "Magnitude"))
    elif colour_by in ("Cp", "T"):
        ColorBy(rep, ("POINTS", colour_by))
    else:
        ColorBy(rep, None)
    if colour_by:
        lut = {"U": lut_u, "Cp": lut_cp, "T": lut_t}[colour_by]
        lut.RescaleTransferFunction(*RANGES[colour_by])
        rep.SetScalarBarVisibility(view, False)
    for k, v in props.items():
        setattr(rep, k, v)
    ALL.append(rep)
    return rep


def hull():
    return with_cp(ExtractSurface(Input=hull_raw))


def plane_slice(normal):
    s = Slice(Input=vol); s.SliceType = "Plane"; s.SliceType.Origin = [0, 0, 0]; s.SliceType.Normal = normal
    return s


def panel(src, lo, hi):
    """Keep the part of a slice inside a box, so that it reads as a finite panel around the vehicle."""
    c = Clip(Input=src); c.ClipType = "Box"
    c.ClipType.Position = list(lo); c.ClipType.Length = [hi[i] - lo[i] for i in range(3)]
    return c


MID_LO, MID_HI = (-112.0, -500.0, -50.0), (46.0, 500.0, 50.0)


ship_grey = show(hull(), None, DiffuseColor=[0.78, 0.8, 0.82], Specular=0.25, SpecularPower=30)
ship_cp = show(hull(), "Cp")
ship_t = show(hull(), "T")

# the y = 0 plane contains the wind direction and the vehicle's long axis
mid_u = show(panel(plane_slice([0, 1, 0]), MID_LO, MID_HI), "U", Ambient=0.35)
mid_cp = show(panel(plane_slice([0, 1, 0]), MID_LO, MID_HI), "Cp", Ambient=0.35, Opacity=0.8)
mid_t = show(panel(plane_slice([0, 1, 0]), MID_LO, MID_HI), "T", Ambient=0.35)

# a plane across the vehicle's long axis, moved from tail to nose
sweep = plane_slice([0, 0, 1])
sweep_u = show(panel(sweep, (-112.0, -40.0, -500.0), (46.0, 40.0, 500.0)), "U", Ambient=0.35)

# streamlines from a sheet of points upstream of the belly, and a few from inside the wake
seed_up = Plane(); seed_up.Origin = [48, -15, -36]; seed_up.Point1 = [48, 15, -36]; seed_up.Point2 = [48, -15, 36]
seed_up.XResolution = 12; seed_up.YResolution = 30
seed_wake = Plane(); seed_wake.Origin = [-14, -7, -24]; seed_wake.Point1 = [-14, 7, -24]; seed_wake.Point2 = [-14, -7, 24]
seed_wake.XResolution = 4; seed_wake.YResolution = 12


def tracer(seed, direction):
    s = StreamTracerWithCustomSource(Input=vol, SeedSource=seed)
    s.Vectors = ["POINTS", "U"]; s.IntegrationDirection = direction; s.IntegratorType = "Runge-Kutta 4-5"
    s.MaximumStreamlineLength = 260.0; s.MaximumSteps = 6000
    return s


lines = AppendDatasets(Input=[tracer(seed_up, "FORWARD"), tracer(seed_wake, "BOTH")])
lines.UpdatePipeline(TIME)
print("streamlines:", lines.GetDataInformation().GetNumberOfCells(), "points", lines.GetDataInformation().GetNumberOfPoints(),
      "arrays", [lines.PointData.GetArray(i).Name for i in range(lines.PointData.GetNumberOfArrays())])
lines_faint = show(ExtractSurface(Input=lines), None, DiffuseColor=[0.55, 0.68, 0.78], AmbientColor=[0.55, 0.68, 0.78], Opacity=0.18,
                   LineWidth=1.0)

# split the polylines into two-point segments once, then pick the segments that make up the moving dashes
ids = CellDatatoPointData(Input=lines); ids.PassCellData = 0          # SeedIds: one number per streamline
segs = Triangulate(Input=ExtractSurface(Input=ids))
segs.UpdatePipeline(TIME)
print("segments:", segs.GetDataInformation().GetNumberOfCells(),
      "arrays", [segs.PointData.GetArray(i).Name for i in range(segs.PointData.GetNumberOfArrays())])
phases = []


def dashes():
    c = Calculator(Input=segs); c.AttributeType = "Point Data"; c.ResultArrayName = "ph"; c.Function = "0*IntegrationTime"
    t = Threshold(Input=c); t.Scalars = ["POINTS", "ph"]; t.ThresholdMethod = "Between"
    t.LowerThreshold = 0.0; t.UpperThreshold = DASH; t.AllScalars = 1
    phases.append(c)
    return t


def set_phase(seconds):
    """Dashes sit where IntegrationTime / PERIOD - phi has a small fractional part; raising phi carries them downstream.
    Every streamline gets its own offset (from its seed number), otherwise all dashes would start in step and travel
    as bands."""
    phi = seconds * SLOW / PERIOD
    x = "(abs(IntegrationTime)/%.4f + SeedIds*0.61803 + 1000 - %.5f)" % (PERIOD, phi)
    f = "%s - floor(%s)" % (x, x)
    for c in phases:
        c.Function = f


d_u = dashes(); d_w = dashes()
set_phase(0.0)
d_u.UpdatePipeline(TIME)
print("dash segments at phase 0:", d_u.GetDataInformation().GetNumberOfCells())
dash_u = show(d_u, "U", RenderLinesAsTubes=1, LineWidth=3.4, Ambient=0.55)
dash_w = show(d_w, None, DiffuseColor=[1, 1, 1], AmbientColor=[1, 1, 1], RenderLinesAsTubes=1, LineWidth=2.4, Ambient=0.75, Opacity=0.9)

# vortices in the wake: an iso-surface of the Q criterion
grad = GradientOfUnstructuredDataSet(Input=vol); grad.ScalarArray = ["POINTS", "U"]; grad.ComputeGradient = 0; grad.ComputeQCriterion = 1
grad.QCriterionArrayName = "Q"
qbox = Clip(Input=grad); qbox.ClipType = "Box"; qbox.ClipType.Position = [-120, -30, -45]; qbox.ClipType.Length = [150, 60, 90]
qiso = Contour(Input=qbox); qiso.ContourBy = ["POINTS", "Q"]; qiso.Isosurfaces = [Q_ISO]
q_u = show(qiso, "U", Specular=0.2)


def show_only(reps):
    for r in ALL:
        r.Visibility = 1 if r in reps else 0


FOCUS = (-14.0, 0.0, 0.0)


def camera(theta_deg, lift, dist=175.0, focus=FOCUS):
    """theta: angle around the wind axis, 90 = broadside, 0 = looking from the nose end. lift: how far the camera sits
    downwind (+) or upwind (-) of the vehicle, in metres; on screen downwind is up."""
    th = math.radians(theta_deg)
    view.CameraFocalPoint = list(focus)
    view.CameraPosition = [focus[0] - lift, focus[1] + dist * math.sin(th), focus[2] + dist * math.cos(th)]
    view.CameraViewUp = [-1.0, 0.0, 0.0]


def ease(x):
    x = max(0.0, min(1.0, x)); return x * x * (3 - 2 * x)


def mix(a, b, k):
    return a + (b - a) * k


def scene_stream(t, T):
    show_only([ship_grey, lines_faint, dash_u])
    camera(mix(58, 122, ease(t / T)), mix(-50, 40, ease(t / T)), 150.0)


def scene_speed(t, T):
    show_only([ship_grey, mid_u, sweep_u, dash_w])
    sweep.SliceType.Origin = [0, 0, mix(-34.0, 34.0, ease(t / T))]
    camera(mix(74, 56, ease(t / T)), mix(12, 38, ease(t / T)), 190.0, (-26.0, 0.0, 0.0))


def scene_pressure(t, T):
    show_only([ship_cp, mid_cp, dash_w])
    camera(mix(60, 120, ease(t / T)), mix(-70, 60, ease(t / T)), 140.0)


def scene_temperature(t, T):
    show_only([ship_t, mid_t, dash_w])
    camera(mix(70, 112, ease(t / T)), mix(-60, 35, ease(t / T)), 140.0)


def scene_vortex(t, T):
    show_only([ship_grey, q_u, lines_faint])
    camera(mix(50, 130, ease(t / T)), mix(60, 25, ease(t / T)), 150.0, (-22.0, 0.0, 0.0))


SCENES = [("stream", 12.0, scene_stream, "U"), ("speed", 10.0, scene_speed, "U"), ("pressure", 10.0, scene_pressure, "Cp"),
          ("temperature", 10.0, scene_temperature, "T"), ("vortex", 8.0, scene_vortex, "U")]

frame, clock, table = 0, 0.0, []
for name, T, fn, bar in SCENES:
    n = int(round(T * FPS))
    todo = [n // 2] if PREVIEW else range(n)
    if ONLY is None or name in ONLY:
        for i in todo:
            t = i / FPS
            set_phase(clock + t)
            fn(t, T)
            path = os.path.join(out_dir, ("pv_%s.png" % name) if PREVIEW else ("cfd_%05d.png" % (frame + i)))
            SaveScreenshot(path, view, ImageResolution=[W, H])
        print(name, "frames", len(todo), "from", frame)
    table.append({"name": name, "start": frame, "frames": n, "bar": bar, "range": RANGES[bar]})
    frame += n
    clock += T
with open(os.path.join(out_dir, "scenes.json"), "w") as f:
    json.dump({"fps": FPS, "width": W, "height": H, "thermal": THERMAL, "temperatureDerived": DERIVED_T, "cells": CELLS, "uInf": U_INF, "tInf": T_INF, "slow": SLOW,
               "qIso": Q_ISO, "scenes": table}, f, indent=1)
print("total frames", frame)
