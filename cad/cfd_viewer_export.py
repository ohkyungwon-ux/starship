# -*- coding: utf-8 -*-
"""Data for the interactive 3D viewer of the runs along the 40-second path (cfd_viewer.html).

  pvpython --force-offscreen-rendering cad/cfd_viewer_export.py <results case> <forces.json> <output folder>

For every solved moment it writes, in the vehicle's own axes (metres; +x belly, +z nose):
  hull     the vehicle surface as triangles, gauge pressure at every point
  volume   air speed and gauge pressure on a regular grid in a box around the vehicle, one byte per value;
           the viewer cuts its movable planes out of this
  lines    streamlines started from a sheet upwind of the vehicle, with travel time and speed along each

Output: data.bin (hull and lines, little endian), vol.bin (the grids) and manifest.json (where everything sits).
cad/cfd_viewer_build.py packs them into the page.
"""
import json
import os
import sys

import numpy as np
from paraview.simple import *  # noqa: F401,F403
from paraview import servermanager as sm
from vtk.util.numpy_support import vtk_to_numpy

case_dir = os.path.abspath(sys.argv[1])
forces = json.load(open(sys.argv[2]))
out_dir = os.path.abspath(sys.argv[3])
os.makedirs(out_dir, exist_ok=True)

RHO = forces["rho"]
VOL_MIN, VOL_MAX, VOL_H = (-64.0, -40.0, -64.0), (64.0, 40.0, 64.0), 1.0     # m: the box and the grid spacing
VOL_SPEED_TOP = 127.5                             # m/s stored as 255
VOL_P_REF = 12000.0                               # Pa: pressure is stored as 128 + 127*sign(p)*sqrt(|p|/VOL_P_REF)
SEED_DIST, SEED_HALF_L, SEED_HALF_Y = 60.0, 42.0, 15.0
SEED_N_L, SEED_N_Y = 20, 4                        # 21 x 5 streamlines
LINE_STEP, LINE_MAX = 2.0, 190.0                  # m between stored points, m of streamline at most
SPEED_Q, POS_Q = 500.0, 100.0                     # line speed as uint16 in 1/500 m/s, line points as int16 in cm

foam = os.path.join(case_dir, "case.foam")
open(foam, "a").close()


def reader(regions, arrays):
    r = OpenFOAMReader(FileName=foam)
    r.CaseType = "Reconstructed Case"
    r.SkipZeroTime = 0
    r.UpdatePipelineInformation()
    r.MeshRegions = regions
    r.CellArrays = arrays
    return r, MergeBlocks(Input=r)


rv, vol = reader(["internalMesh"], ["U", "p"])
rs, hull_i = reader(["patch/ship"], ["p"])
hull = Triangulate(Input=ExtractSurface(Input=hull_i))

dims = [int(round((b - a) / VOL_H)) + 1 for a, b in zip(VOL_MIN, VOL_MAX)]
grid = ResampleToImage(Input=vol)
grid.UseInputBounds = 0
grid.SamplingBounds = [VOL_MIN[0], VOL_MAX[0], VOL_MIN[1], VOL_MAX[1], VOL_MIN[2], VOL_MAX[2]]
grid.SamplingDimensions = dims

seed = Plane()
seed.XResolution, seed.YResolution = SEED_N_Y, SEED_N_L
seed.Origin = [SEED_DIST, -SEED_HALF_Y, -SEED_HALF_L]
seed.Point1 = [SEED_DIST, SEED_HALF_Y, -SEED_HALF_L]
seed.Point2 = [SEED_DIST, -SEED_HALF_Y, SEED_HALF_L]
tracer = StreamTracerWithCustomSource(Input=vol, SeedSource=seed)
tracer.Vectors = ["POINTS", "U"]
tracer.IntegrationDirection = "FORWARD"
tracer.IntegratorType = "Runge-Kutta 4-5"
tracer.MaximumStreamlineLength = LINE_MAX
tracer.MaximumSteps = 6000


def fetch(src, t):
    src.UpdatePipeline(t)
    return sm.Fetch(src)


def tris(pd):
    off = vtk_to_numpy(pd.GetPolys().GetOffsetsArray())
    conn = vtk_to_numpy(pd.GetPolys().GetConnectivityArray())
    assert np.all(np.diff(off) == 3), "not all triangles"
    return conn.reshape(-1, 3).astype(np.int64)


def points(pd):
    return vtk_to_numpy(pd.GetPoints().GetData()).astype(np.float64)


def fill_inside(a, valid):
    """Values of the grid points inside the vehicle, taken from their neighbours layer by layer.

    Without this a plane close to the skin would blend the wall pressure with whatever sits inside.
    """
    a, v = a.copy(), valid.copy()
    while not v.all():
        total, count = np.zeros(a.shape), np.zeros(a.shape)
        for ax in range(3):
            for sh in (1, -1):
                va, aa = np.roll(v, sh, ax), np.roll(a, sh, ax)
                edge = [slice(None)] * 3
                edge[ax] = 0 if sh == 1 else -1
                va[tuple(edge)] = False                    # np.roll wraps around: the far side is no neighbour
                total += np.where(va, aa, 0.0)
                count += va
        new = (~v) & (count > 0)
        if not new.any():
            break
        a[new] = total[new] / count[new]
        v |= new
    return a


blobs, manifest = [], {"arrays": {}}
offset = 0


def put(name, arr):
    global offset
    a = np.ascontiguousarray(arr)
    b = a.tobytes()
    manifest["arrays"][name] = {"dtype": a.dtype.name, "offset": offset, "count": int(a.size)}
    blobs.append(b)
    pad = (-len(b)) % 8                                    # every array starts on an 8-byte boundary
    blobs.append(b"\0" * pad)
    offset += len(b) + pad


# the time folders of the collected case: "0" holds the first state but ParaView skips it, 0.5 is its copy
times = sorted(float(t) for t in rv.TimestepValues)
states = forces["states"]


def folder(t):
    want = 0.5 if t == 0 else t
    return min(times, key=lambda x: abs(x - want))


# ---- geometry that does not change
t0 = folder(states[0]["t"])
pd = fetch(hull, t0)
h_pts, h_tri = points(pd), tris(pd)
put("hull.pos", h_pts.astype(np.float32))
put("hull.tri", h_tri.astype(np.uint32))
print("hull: %d points, %d triangles, bounds %s" % (len(h_pts), len(h_tri), np.round(np.r_[h_pts.min(0), h_pts.max(0)], 2)))
print("volume: %s points, spacing %g m" % (dims, VOL_H))

# ---- one set of values per solved moment
out_states = []
n_vox = dims[0] * dims[1] * dims[2]
shape = (dims[2], dims[1], dims[0])                        # VTK runs x fastest, then y, then z
with open(os.path.join(out_dir, "vol.bin"), "wb") as vf:
    for k, s in enumerate(states):
        t = folder(s["t"])
        pd = fetch(hull, t)
        assert pd.GetNumberOfPoints() == len(h_pts)
        p = RHO * vtk_to_numpy(pd.GetPointData().GetArray("p")).astype(np.float64)
        put("hull.p.%d" % k, np.clip(np.round(p), -32767, 32767).astype(np.int16))             # Pa (gauge)

        # the grid: speed is zero inside the vehicle, pressure is carried inward from the skin
        im = fetch(grid, t)
        assert im.GetNumberOfPoints() == n_vox and tuple(im.GetDimensions()) == tuple(dims)
        valid = vtk_to_numpy(im.GetPointData().GetArray("vtkValidPointMask")).astype(bool).reshape(shape)
        spd = np.linalg.norm(vtk_to_numpy(im.GetPointData().GetArray("U")).astype(np.float64), axis=1).reshape(shape)
        gp = RHO * vtk_to_numpy(im.GetPointData().GetArray("p")).astype(np.float64).reshape(shape)
        spd[~valid] = 0.0
        gp = fill_inside(np.where(valid, gp, 0.0), valid)
        enc_p = np.sign(gp) * np.sqrt(np.minimum(np.abs(gp) / VOL_P_REF, 1.0))
        vf.write(np.clip(np.round(spd / VOL_SPEED_TOP * 255.0), 0, 255).astype(np.uint8).tobytes())
        vf.write(np.clip(np.round(128.0 + 127.0 * enc_p), 1, 255).astype(np.uint8).tobytes())

        # streamlines: the sheet sits across the wind, SEED_DIST upwind of the vehicle
        w = np.array(s["windBody"], dtype=float)
        v = float(np.linalg.norm(w))
        n_lines = n_pts = 0
        if v > 1.0:
            wx, wz = w[0] / v, w[2] / v
            cx, cz = -wx * SEED_DIST, -wz * SEED_DIST
            ex, ez = -wz, wx
            o = [cx - ex * SEED_HALF_L, -SEED_HALF_Y, cz - ez * SEED_HALF_L]
            seed.Origin = o
            seed.Point1 = [o[0], SEED_HALF_Y, o[2]]
            seed.Point2 = [cx + ex * SEED_HALF_L, -SEED_HALF_Y, cz + ez * SEED_HALF_L]
            pd = fetch(tracer, t)
            lp = points(pd)
            lu = np.linalg.norm(vtk_to_numpy(pd.GetPointData().GetArray("U")).astype(np.float64), axis=1)
            lt = np.abs(vtk_to_numpy(pd.GetPointData().GetArray("IntegrationTime")).astype(np.float64))
            off = vtk_to_numpy(pd.GetLines().GetOffsetsArray())
            conn = vtk_to_numpy(pd.GetLines().GetConnectivityArray())
            pos, tim, spl, cnt = [], [], [], []
            for a, b in zip(off[:-1], off[1:]):
                ids = conn[a:b]
                if len(ids) < 2:
                    continue
                q = lp[ids]
                arc = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]
                if arc[-1] < 2 * LINE_STEP:
                    continue
                at = np.arange(0.0, arc[-1], LINE_STEP)
                pos.append(np.stack([np.interp(at, arc, q[:, j]) for j in range(3)], axis=1))
                tim.append(np.interp(at, arc, lt[ids]))
                spl.append(np.interp(at, arc, lu[ids]))
                cnt.append(len(at))
            n_lines, n_pts = len(cnt), int(sum(cnt))
            put("lines.pos.%d" % k, np.clip(np.round(np.concatenate(pos) * POS_Q), -32767, 32767).astype(np.int16))
            put("lines.t.%d" % k, np.concatenate(tim).astype(np.float32))
            put("lines.v.%d" % k, np.clip(np.round(np.concatenate(spl) * SPEED_Q), 0, 65535).astype(np.uint16))
            put("lines.n.%d" % k, np.array(cnt, dtype=np.uint16))
        out_states.append({"t": s["t"], "speed": s["speed"], "aoaDeg": s["aoaDeg"], "windBody": s["windBody"], "cd": s["cd"],
                           "lines": n_lines})
        print("state %2d  t %5.1f  V %5.1f  hull p %7.0f .. %6.0f Pa  grid: speed max %5.1f, p %7.0f .. %6.0f, inside %d  lines %3d"
              % (k, s["t"], v, p.min(), p.max(), spd.max(), gp.min(), gp.max(), int((~valid).sum()), n_lines))
        sys.stdout.flush()

manifest.update({"states": out_states, "rho": RHO, "areaRef": forces["areaRef"], "speedQ": SPEED_Q, "posQ": POS_Q,
                 "lineStep": LINE_STEP, "bytes": offset,
                 "vol": {"dims": dims, "min": list(VOL_MIN), "h": VOL_H, "speedTop": VOL_SPEED_TOP, "pRef": VOL_P_REF,
                         "bytes": 2 * n_vox * len(states)}})                # per moment: speed grid, then pressure grid
with open(os.path.join(out_dir, "data.bin"), "wb") as f:
    for b in blobs:
        f.write(b)
json.dump(manifest, open(os.path.join(out_dir, "manifest.json"), "w"))
print("wrote data.bin %.2f MB, vol.bin %.2f MB" % (offset / 1e6, 2 * n_vox * len(states) / 1e6))
