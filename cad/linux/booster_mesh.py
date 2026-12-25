#!/usr/bin/env python3
"""Air around the falling booster, for wind from any direction in the x-z plane. Writes booster.geo and meshes it.

  python3 cad/linux/booster_mesh.py <work folder>          needs Gmsh 4 with OpenCASCADE

Same axes as the ship's case: +z toward the top of the stage, +x away from the tower; metres; centred at mid-length.
Sizes come from src/00_core.js and src/45_booster.js. What is simplified: the open hot-stage truss is left out, the space
between the nozzles is filled up to the exit plane (the thirteen exits that burn lie flush in that face), and each grid
fin is a slab of porous medium (see booster in case.py), because its vanes are far finer than the mesh.
Groups: farfield, vehicle, nozzle0..nozzle12 (3 centre, 10 middle, in the scene's order), volumes air and fins.
"""
import math
import os
import subprocess
import sys

R, SKIRT, EXIT, TOP = 4.5, -33.4, -36.15, 32.15
FIN_Z, FIN_L, FIN_W, FIN_D = 29.2, 3.8, 3.4, 0.5
BOX = (-140.0, -90.0, -180.0, 280.0, 180.0, 310.0)
H_BODY, H_EXIT, H_CORE, H_PLUME, H_NEAR, H_FAR = 0.62, 0.21, 0.55, 1.35, 4.0, 16.0


def nozzles():                       # the scene's z axis points along -y here, hence the minus
    ring = lambda n, r, off: [(r * math.cos(2 * math.pi * (i / n + off)), -r * math.sin(2 * math.pi * (i / n + off))) for i in range(n)]
    return ring(3, 1.1, 0.5) + ring(10, 2.5, 0.05)


def geo():
    g = ['SetFactory("OpenCASCADE");', "Box(1) = {%g, %g, %g, %g, %g, %g};" % BOX,
         "Cylinder(2) = {0, 0, %g, 0, 0, %g, %g};" % (SKIRT, TOP - SKIRT, R),
         "Cylinder(3) = {0, 0, %g, 0, 0, %g, 4.95};" % (EXIT, SKIRT - EXIT)]
    foot, out = 4.95 - 36.15, R + 1.35
    solids = [2, 3]
    for k, (deg, top) in enumerate([(160, 0.65), (200, 0.65), (59, -7.6), (301, -7.6)]):          # chines
        n = 100 + 10 * k
        for j, (r, z) in enumerate([(R - 0.3, foot), (out, foot + 1.2), (out, top - 4.2), (R - 0.3, top)]):
            g.append("Point(%d) = {%g, -0.625, %g};" % (n + j, r, z))
        g += ["Line(%d) = {%d, %d};" % (n + j, n + j, n + (j + 1) % 4) for j in range(4)]
        g += ["Curve Loop(%d) = {%d:%d}; Plane Surface(%d) = {%d};" % (n, n, n + 3, n, n),
              "e%d[] = Extrude {0, 1.25, 0} { Surface{%d}; };" % (k, n), "Rotate {{0, 0, 1}, {0, 0, 0}, %g} { Volume{e%d[1]}; }" % (math.radians(-deg), k)]
        solids.append("e%d[1]" % k)
    g += ["body() = BooleanUnion{ Volume{2}; Delete; }{ Volume{%s}; Delete; };" % ", ".join(map(str, solids[1:])),
          "air() = BooleanDifference{ Volume{1}; Delete; }{ Volume{body()}; Delete; };"]
    ids = []
    for k, deg in enumerate([90, 270, 0]):                                                         # porous fins
        g += ["Box(%d) = {%g, %g, %g, %g, %g, %g};" % (900 + k, R + 0.12, -FIN_W / 2, FIN_Z - FIN_D / 2, FIN_L, FIN_W, FIN_D),
              "Rotate {{0, 0, 1}, {0, 0, 0}, %g} { Volume{%d}; }" % (math.radians(-deg), 900 + k)]
        ids.append(str(900 + k))
    for i, (x, y) in enumerate(nozzles()):
        g.append("Disk(%d) = {%g, %g, %g, 0.65};" % (5000 + i, x, y, EXIT))
    g += ["frag() = BooleanFragments{ Volume{air()}; Delete; }{ Volume{%s}; Surface{5000:5012}; Delete; };" % ", ".join(ids),
          "fins() = {};"]
    for k, deg in enumerate([90, 270, 0]):
        c, s, m = math.cos(math.radians(-deg)), math.sin(math.radians(-deg)), R + 0.12 + FIN_L / 2
        hx, hy = (FIN_L / 2, FIN_W / 2) if deg == 0 else (FIN_W / 2, FIN_L / 2)
        g.append("fins() += Volume In BoundingBox {%g, %g, %g, %g, %g, %g};" % (m * c - hx - .05, m * s - hy - .05, FIN_Z - .3, m * c + hx + .05, m * s + hy + .05, FIN_Z + .3))
    g += ["all() = Volume{:}; all() -= fins();", "far() = Abs(Boundary{ Volume{all()}; });", "near() = Surface In BoundingBox {-12, -12, -40, 12, 12, 40};",
          "far() -= near();", "skin() = Abs(CombinedBoundary{ Volume{:}; }); skin() -= far();"]
    for i, (x, y) in enumerate(nozzles()):
        g += ["n%d() = Surface In BoundingBox {%g, %g, %g, %g, %g, %g};" % (i, x - .7, y - .7, EXIT - .05, x + .7, y + .7, EXIT + .05),
              'skin() -= n%d(); Physical Surface("nozzle%d") = {n%d()};' % (i, i, i)]
    g += ['Physical Surface("farfield") = {far()};', 'Physical Surface("vehicle") = {skin()};', 'Physical Volume("air") = {all()};', 'Physical Volume("fins") = {fins()};',
          "Field[1] = Distance; Field[1].SurfacesList = {skin()}; Field[1].Sampling = 20;",
          "Field[2] = Threshold; Field[2].InField = 1; Field[2].SizeMin = %g; Field[2].SizeMax = %g; Field[2].DistMin = 0.8; Field[2].DistMax = 28; Field[2].StopAtDistMax = 1;" % (H_BODY, H_NEAR),
          "Field[3] = Threshold; Field[3].InField = 1; Field[3].SizeMin = %g; Field[3].SizeMax = %g; Field[3].DistMin = 34; Field[3].DistMax = 130;" % (H_NEAR, H_FAR),
          "Field[5] = Distance; Field[5].SurfacesList = {%s}; Field[5].Sampling = 15;" % ", ".join("n%d()" % i for i in range(13)),
          "Field[6] = Threshold; Field[6].InField = 5; Field[6].SizeMin = %g; Field[6].SizeMax = %g; Field[6].DistMin = 0.4; Field[6].DistMax = 18; Field[6].StopAtDistMax = 1;" % (H_EXIT, H_NEAR)]
    for n, (h, r, z, half) in enumerate([(H_CORE, 4.2, EXIT - 9, 9), (H_PLUME, 9, EXIT - 38, 38)], start=7):
        g.append("Field[%d] = Cylinder; Field[%d].VIn = %g; Field[%d].VOut = 1000; Field[%d].Radius = %g; Field[%d].XCenter = 0; Field[%d].YCenter = 0; Field[%d].ZCenter = %g; Field[%d].XAxis = 0; Field[%d].YAxis = 0; Field[%d].ZAxis = %g;"
                 % (n, n, h, n, n, r, n, n, n, z, n, n, n, half))
    g += ["Field[4] = Min; Field[4].FieldsList = {2, 3, 6, 7, 8}; Background Field = 4;",
          "Mesh.MeshSizeExtendFromBoundary = 0; Mesh.MeshSizeFromPoints = 0; Mesh.MeshSizeFromCurvature = 0;",
          "Mesh.Algorithm = 6; Mesh.Algorithm3D = 1; Mesh.Optimize = 1; Mesh.MshFileVersion = 2.2;"]
    return "\n".join(g) + "\n"


if __name__ == "__main__":
    work = os.path.abspath(sys.argv[1])
    os.makedirs(work, exist_ok=True)
    open(os.path.join(work, "booster.geo"), "w").write(geo())
    r = subprocess.run(["gmsh", "booster.geo", "-3", "-o", "mesh.msh", "-nt", "4"], cwd=work, capture_output=True, text=True)
    open(os.path.join(work, "gmsh.log"), "w").write(r.stdout + r.stderr)
    print("\n".join(t for t in (r.stdout + r.stderr).splitlines() if "Error" in t or "Warning" in t or "nodes" in t or "quality" in t)[-1500:])
