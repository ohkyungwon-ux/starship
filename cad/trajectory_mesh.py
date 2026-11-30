# -*- coding: utf-8 -*-
"""Mesh for the runs along the 40-second trajectory, where the relative wind turns from belly-on to tail-on.

Unlike cad/out/fluid_bellyflop.msh (refined only downwind of the belly), this one is refined in a shell all around the
vehicle and has a single outer boundary, so the wind may come from any direction in the plane of the flip.

  freecadcmd cad/trajectory_mesh.py            (or exec it from a runner that sets __file__)
  python cad/trajectory_mesh.py jet            (FreeCAD's bin/python.exe) the variant with the three centre nozzles

Writes cad/out/fluid_traj.step, .geo, .msh (format 2.2, metres; groups `farfield`, `ship`, volume `air`).

The `jet` variant (fluid_traj_jet.*) adds the three centre engines as plain stubs under the base, where the 3D scene
has them (src/40_ship.js: ENG_C, NOZZLE_R, engineY). Their exit faces become the groups `nozzle0`, `nozzle1`,
`nozzle2`, in the order of the scene's throttle values, so that each can blow on its own; the mesh is finer at the
exits and in a column behind the tail where the jets run.
"""
import os
import shutil
import subprocess
import sys
import tempfile

import FreeCAD as App
import Part

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()
BOX = {"x": (-150.0, 150.0), "y": (-95.0, 95.0), "z": (-150.0, 150.0)}      # m, vehicle centred at the origin
H_SHIP, H_NEAR, H_FAR = 0.5, 3.6, 14.0                                       # m: on the vehicle, in the shell, far away
R_NEAR, R_FAR = 30.0, 135.0                                                  # m from the vehicle surface
# centre engines in the CAD frame (+x belly, +z nose): the lone one on the back side, the pair toward the belly
NOZZLES = ((-0.95, 0.0), (0.475, 0.8227), (0.475, -0.8227))                  # m: x, y of nozzle 0, 1, 2
NOZZLE_R, NOZZLE_EXIT_Z = 0.65, -27.25                                       # m: exit radius, exit plane (1.2 m below the base)
H_EXIT, H_CORE, H_PLUME = 0.14, 0.4, 1.0                                     # m: at the exits, in the first 20 m of the jets, further down


def geometry():
    path = os.path.join(HERE, "starship_freecad.py")
    ns = {"__name__": "starship_freecad", "__file__": path}
    with open(path, encoding="utf-8") as f:
        exec(compile(f.read(), path, "exec"), ns)
    return ns


def build(out_dir=None, config="bellyflop", jets=False):
    geo_ns = geometry()
    out_dir = out_dir or os.path.join(HERE, "out")
    os.makedirs(out_dir, exist_ok=True)
    m, vec = geo_ns["M"], geo_ns["V"]
    (x0, x1), (y0, y1), (z0, z1) = BOX["x"], BOX["y"], BOX["z"]
    ship = geo_ns["make_ship"](config)
    name = "fluid_traj_jet" if jets else "fluid_traj"
    if jets:
        base_z = -geo_ns["HALF"]
        for x, y in NOZZLES:                                   # a stub from just inside the base down to the exit plane
            ship = ship.fuse(Part.makeCylinder(NOZZLE_R * m, (base_z + 0.3 - NOZZLE_EXIT_Z) * m, vec(x, y, NOZZLE_EXIT_Z)))
        ship = ship.removeSplitter()
    fluid = Part.makeBox((x1 - x0) * m, (y1 - y0) * m, (z1 - z0) * m, vec(x0, y0, z0)).cut(ship)
    print("fluid: valid", fluid.isValid(), "solids", len(fluid.Solids), "faces", len(fluid.Faces), "volume m3 %.0f" % (fluid.Volume / 1e9))
    step = os.path.join(out_dir, name + ".step")
    geo = os.path.join(out_dir, name + ".geo")
    msh = os.path.join(out_dir, name + ".msh")
    fluid.exportStep(step)
    nozzle_groups, nozzle_fields, fields = "", "", "2, 3"
    if jets:
        for i, (x, y) in enumerate(NOZZLES):
            nozzle_groups += ("n%d() = Surface In BoundingBox {%g, %g, %g, %g, %g, %g};\nship() -= n%d();\nPhysical Surface(\"nozzle%d\") = {n%d()};\n"
                              % (i, x - NOZZLE_R - 0.05, y - NOZZLE_R - 0.05, NOZZLE_EXIT_Z - 0.05, x + NOZZLE_R + 0.05, y + NOZZLE_R + 0.05,
                                 NOZZLE_EXIT_Z + 0.05, i, i, i))
        # fine at the exits; a finer column where the three jets are still apart, a coarser one for the plume beyond
        nozzle_fields = """Field[5] = Distance; Field[5].SurfacesList = {n0(), n1(), n2()}; Field[5].Sampling = 20;
Field[6] = Threshold; Field[6].InField = 5; Field[6].SizeMin = %(he)g; Field[6].SizeMax = %(hn)g; Field[6].DistMin = 0.6; Field[6].DistMax = 16; Field[6].StopAtDistMax = 1;
Field[7] = Cylinder; Field[7].VIn = %(hc)g; Field[7].VOut = 1000; Field[7].Radius = 3.2;
Field[7].XCenter = 0; Field[7].YCenter = 0; Field[7].ZCenter = %(zc)g; Field[7].XAxis = 0; Field[7].YAxis = 0; Field[7].ZAxis = 10;
Field[8] = Cylinder; Field[8].VIn = %(hp)g; Field[8].VOut = 1000; Field[8].Radius = 7;
Field[8].XCenter = 0; Field[8].YCenter = 0; Field[8].ZCenter = %(zp)g; Field[8].XAxis = 0; Field[8].YAxis = 0; Field[8].ZAxis = 43;
""" % {"he": H_EXIT, "hn": H_NEAR, "hc": H_CORE, "hp": H_PLUME, "zc": NOZZLE_EXIT_Z - 10.0, "zp": NOZZLE_EXIT_Z - 43.0}
        fields = "2, 3, 6, 7, 8"
    with open(geo, "w", encoding="utf-8", newline="\n") as f:
        f.write("""// Air around the ship for wind from any direction in the x-z plane. Units: metres.
SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "M";
v() = ShapeFromFile("%(name)s.step");
ship() = Surface In BoundingBox {-30, -30, -40, 30, 30, 40};
all() = Abs(Boundary{ Volume{v()}; });
far() = all();
far() -= ship();
Physical Surface("farfield") = {far()};
%(groups)sPhysical Surface("ship") = {ship()};
Physical Volume("air") = {v()};
Field[1] = Distance; Field[1].SurfacesList = {ship()}; Field[1].Sampling = 20;
Field[2] = Threshold; Field[2].InField = 1; Field[2].SizeMin = %(hs)g; Field[2].SizeMax = %(hn)g;
Field[2].DistMin = 1.0; Field[2].DistMax = %(rn)g; Field[2].StopAtDistMax = 1;
Field[3] = Threshold; Field[3].InField = 1; Field[3].SizeMin = %(hn)g; Field[3].SizeMax = %(hf)g;
Field[3].DistMin = %(rn2)g; Field[3].DistMax = %(rf)g;
%(nozzle_fields)sField[4] = Min; Field[4].FieldsList = {%(fields)s};
Background Field = 4;
Mesh.MeshSizeExtendFromBoundary = 0; Mesh.MeshSizeFromPoints = 0; Mesh.MeshSizeFromCurvature = 0;
Mesh.Algorithm = 6; Mesh.Algorithm3D = 1; Mesh.Optimize = 1; Mesh.MshFileVersion = 2.2;
""" % {"hs": H_SHIP, "hn": H_NEAR, "hf": H_FAR, "rn": R_NEAR, "rn2": R_NEAR + 6.0, "rf": R_FAR, "name": name,
       "groups": nozzle_groups, "nozzle_fields": nozzle_fields, "fields": fields})
    exe = geo_ns["find_gmsh"]()
    work = tempfile.mkdtemp(prefix="starship_gmsh_")          # Gmsh cannot open paths with non-ASCII characters
    for p in (step, geo):
        shutil.copy(p, work)
    tmp_msh = os.path.join(work, os.path.basename(msh))
    r = subprocess.run([exe, os.path.basename(geo), "-3", "-o", tmp_msh, "-nt", "8"], cwd=work,
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    log = ((r.stdout or "") + (r.stderr or "")).strip().splitlines()
    with open(os.path.join(out_dir, name + ".gmsh.log"), "w", encoding="utf-8") as f:
        f.write("\n".join(log) + "\n")
    print("\n".join("   | " + t for t in log if ("Error" in t or "nodes" in t or "Done meshing 3D" in t or "quality <" in t or "Warning" in t))[-1800:])
    if os.path.isfile(tmp_msh):
        shutil.copy(tmp_msh, msh)
    shutil.rmtree(work, ignore_errors=True)
    print("gmsh exit", r.returncode, "->", msh if os.path.isfile(msh) else None)
    return msh


if __name__ in ("__main__", "trajectory_mesh"):
    build(jets="jet" in sys.argv[1:])
