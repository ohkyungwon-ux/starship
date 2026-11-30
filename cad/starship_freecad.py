# -*- coding: utf-8 -*-
"""Starship outer shape for FreeCAD: build the solid, export STEP / STL, and
mesh the air around it with Gmsh.

Run inside FreeCAD (Python console, Macro, or the FreeCAD MCP execute_code tool):

    exec(open(r"<this file>", encoding="utf-8").read())
    out = build_all()            # both configurations, STEP + STL
    mesh_fluid("bellyflop")      # tetra mesh of the air box (needs gmsh)

The shape is the same simplified outer mould line the 3D scene in this folder
uses (src/00_core.js, src/40_ship.js): a 9 m barrel, a 17 m spherically blunted
tangent-ogive nose and four flat flaps. No engines, pins or internal parts.

Frame:  +Z nose,  +X windward (tiled belly),  flaps on +/-Y.   Model units: mm
(STEP is true size); the STL and the Gmsh mesh are written in metres.
"""
import math
import os
import subprocess

import FreeCAD as App
import Part

M = 1000.0                                   # millimetres per metre

# ── dimensions (metres) ───────────────────────────────────────────────────────
LENGTH = 52.1                                # published ship length
RADIUS = 4.5                                 # 9 m diameter
NOSE_L = 17.0                                # nose length (shoulder to tip)
TIP_R = 0.6                                  # radius of the blunted tip
FLAP_SPAN = 4.0                              # outboard reach of a rear flap: 9 + 2 x 4 = 17 m span
FLAP_T = 0.38                                # plate thickness
HALF = LENGTH / 2.0
Y_SHOULDER = HALF - NOSE_L                   # station where the barrel meets the nose
K = FLAP_SPAN / 5.0                          # flaps were drawn 5 m deep in the scene, scaled to the published span

# fold angle of the flaps in degrees: 0 = spread flat sideways, 90 = folded against the leeward side
CONFIGS = {
    "bellyflop": {"fwd": 17.0, "aft": 24.0},     # held part-open during the horizontal fall
    "catch": {"fwd": 57.0, "aft": 76.0},         # folded away for the vertical descent
}

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()


def V(x, y, z):
    return App.Vector(x * M, y * M, z * M)


def nose_radius(z):
    """Hull radius (m) at station z (m)."""
    s = z - Y_SHOULDER
    if s <= 0:
        return RADIUS
    rho, cap_c, th_t = _ogive()
    if s <= rho * math.sin(th_t):
        return RADIUS - rho + math.sqrt(rho * rho - s * s)
    d = s - cap_c
    return math.sqrt(max(0.0, TIP_R * TIP_R - d * d))


def _ogive():
    rho = (((NOSE_L - TIP_R) ** 2) / (RADIUS - TIP_R) + RADIUS + TIP_R) * 0.5
    cap_c = NOSE_L - TIP_R
    th_t = math.asin(cap_c / (rho - TIP_R))
    return rho, cap_c, th_t


def make_hull():
    """Barrel + blunted ogive, as one revolved solid."""
    rho, cap_c, th_t = _ogive()
    psi_t = math.pi / 2 - th_t
    og = lambda th: V(RADIUS - rho + rho * math.cos(th), 0, Y_SHOULDER + rho * math.sin(th))
    cap = lambda ps: V(TIP_R * math.sin(ps), 0, Y_SHOULDER + cap_c + TIP_R * math.cos(ps))
    p0, p1, p2 = V(0, 0, -HALF), V(RADIUS, 0, -HALF), V(RADIUS, 0, Y_SHOULDER)
    p3, p4 = og(th_t), V(0, 0, HALF)
    edges = [
        Part.makeLine(p0, p1),
        Part.makeLine(p1, p2),
        Part.Arc(p2, og(th_t / 2), p3).toShape(),
        Part.Arc(p3, cap(psi_t / 2), p4).toShape(),
        Part.makeLine(p4, p0),
    ]
    face = Part.Face(Part.Wire(edges))
    return face.revolve(App.Vector(0, 0, 0), App.Vector(0, 0, 1), 360)


def _plate(points_yz, hinge_a, hinge_b, fold_deg, side):
    """A flat flap: polygon in the YZ plane (metres), thickened in X, folded about its hinge line.

    side = +1 for the +Y flap, -1 for its mirror image on -Y.
    """
    pts = [V(-FLAP_T / 2, side * y, z) for (y, z) in points_yz]
    wire = Part.makePolygon(pts + [pts[0]])
    solid = Part.Face(wire).extrude(App.Vector(FLAP_T * M, 0, 0))
    a = V(0, side * hinge_a[0], hinge_a[1])
    b = V(0, side * hinge_b[0], hinge_b[1])
    # turning about +Z by +angle carries +Y toward -X (the leeward side); the mirror flap turns the other way
    solid.rotate(a, b.sub(a), side * fold_deg)
    return solid


def make_flaps(fold_fwd, fold_aft):
    out = []
    # rear pair: hinge along the barrel, from 0.5 m above the base for 13 m
    z0 = -HALF + 0.5
    aft = [(RADIUS - 0.3, z0), (RADIUS + 5.0 * K, z0 + 0.45), (RADIUS + 5.0 * K, z0 + 8.95), (RADIUS - 0.3, z0 + 13.0)]
    # forward pair: hinge follows the nose
    zf0, zf1 = Y_SHOULDER + 4.5, Y_SHOULDER + 14.0
    ya, yb = nose_radius(zf0) - 0.02, nose_radius(zf1) - 0.02
    fwd = [(ya - 0.35, zf0), (ya + 4.5 * K, zf0), (ya + 4.05 * K, zf0 + 5.1), (yb - 0.30, zf1)]
    for side in (1, -1):
        out.append(_plate(aft, (RADIUS, z0), (RADIUS, z0 + 13.0), fold_aft, side))
        out.append(_plate(fwd, (ya, zf0), (yb, zf1), fold_fwd, side))
    return out


def make_ship(config="bellyflop"):
    c = CONFIGS[config]
    hull = make_hull()
    ship = hull.fuse(make_flaps(c["fwd"], c["aft"])).removeSplitter()
    if ship.ShapeType != "Solid":
        solids = ship.Solids
        ship = max(solids, key=lambda s: s.Volume) if solids else ship
    return ship


def report(shape, name):
    bb = shape.BoundBox
    print("%s: valid=%s closed=%s solids=%d faces=%d  volume=%.1f m3  area=%.1f m2" % (
        name, shape.isValid(), shape.isClosed(), len(shape.Solids), len(shape.Faces),
        shape.Volume / M ** 3, shape.Area / M ** 2))
    print("   box X %.2f..%.2f  Y %.2f..%.2f  Z %.2f..%.2f m" % (
        bb.XMin / M, bb.XMax / M, bb.YMin / M, bb.YMax / M, bb.ZMin / M, bb.ZMax / M))


def write_stl_m(shape, path, solid_name, lin_defl=0.02, ang_defl=0.2):
    """ASCII STL in metres, with a named solid (what snappyHexMesh expects)."""
    import MeshPart
    mesh = MeshPart.meshFromShape(Shape=shape, LinearDeflection=lin_defl * M, AngularDeflection=ang_defl, Relative=False)
    with open(path, "w", encoding="ascii") as f:
        f.write("solid %s\n" % solid_name)
        for facet in mesh.Facets:
            n = facet.Normal
            f.write(" facet normal %.6e %.6e %.6e\n  outer loop\n" % (n.x, n.y, n.z))
            for p in facet.Points:
                f.write("   vertex %.6e %.6e %.6e\n" % (p[0] / M, p[1] / M, p[2] / M))
            f.write("  endloop\n endfacet\n")
        f.write("endsolid %s\n" % solid_name)
    return mesh.CountFacets


def build_all(out_dir=None, doc_name="Starship"):
    """Build every configuration into a document and export STEP + STL. Returns {config: paths}."""
    out_dir = out_dir or os.path.join(HERE, "out")
    os.makedirs(out_dir, exist_ok=True)
    doc = App.getDocument(doc_name) if doc_name in App.listDocuments() else App.newDocument(doc_name)
    result = {}
    for i, config in enumerate(CONFIGS):
        ship = make_ship(config)
        report(ship, config)
        name = "Ship_" + config
        obj = doc.getObject(name) or doc.addObject("Part::Feature", name)
        obj.Shape = ship
        obj.Placement.Base = App.Vector(i * 30 * M, 0, 0)      # side by side in the document only
        step = os.path.join(out_dir, "starship_%s.step" % config)
        stl = os.path.join(out_dir, "starship_%s.stl" % config)
        ship.exportStep(step)
        n = write_stl_m(ship, stl, "ship")
        print("   wrote %s and %s (%d triangles)" % (os.path.basename(step), os.path.basename(stl), n))
        result[config] = {"step": step, "stl": stl}
    doc.recompute()
    doc.saveAs(os.path.join(out_dir, "starship.FCStd"))
    return result


# ── Gmsh: tetrahedral mesh of the air around the ship ─────────────────────────
# Air box in metres. In the belly-flop case the air comes from +X (the belly side) and leaves toward -X.
BOX = {"x": (-160.0, 90.0), "y": (-90.0, 90.0), "z": (-100.0, 100.0)}


def find_gmsh():
    import shutil
    cands = [os.path.join(App.getHomePath(), "bin", "gmsh.exe"), os.path.join(App.getHomePath(), "bin", "gmsh")]
    pref = App.ParamGet("User parameter:BaseApp/Preferences/Mod/Fem/Gmsh").GetString("gmshBinaryPath", "")
    for c in [pref] + cands + [shutil.which("gmsh") or ""]:
        if c and os.path.isfile(c):
            return c
    return None


def mesh_fluid(config="bellyflop", out_dir=None, h_ship=0.35, h_far=12.0, run=True):
    """Write the air volume (box minus ship) as STEP, a .geo for it, and run Gmsh to a .msh (format 2.2)."""
    out_dir = out_dir or os.path.join(HERE, "out")
    os.makedirs(out_dir, exist_ok=True)
    ship = make_ship(config)
    (x0, x1), (y0, y1), (z0, z1) = BOX["x"], BOX["y"], BOX["z"]
    box = Part.makeBox((x1 - x0) * M, (y1 - y0) * M, (z1 - z0) * M, V(x0, y0, z0))
    fluid = box.cut(ship)
    report(fluid, "fluid_" + config)
    step = os.path.join(out_dir, "fluid_%s.step" % config)
    fluid.exportStep(step)
    geo = os.path.join(out_dir, "fluid_%s.geo" % config)
    msh = os.path.join(out_dir, "fluid_%s.msh" % config)
    e = 0.05
    slab = lambda ax, v: {"x": (v - e, y0 - e, z0 - e, v + e, y1 + e, z1 + e),
                          "y": (x0 - e, v - e, z0 - e, x1 + e, v + e, z1 + e),
                          "z": (x0 - e, y0 - e, v - e, x1 + e, y1 + e, v + e)}[ax]
    bbx = lambda t: "{%s}" % ", ".join("%.3f" % q for q in t)
    lines = [
        '// air around the ship, configuration "%s"; lengths in metres' % config,
        'SetFactory("OpenCASCADE");',
        'Geometry.OCCTargetUnit = "M";',
        'v() = ShapeFromFile("%s");' % os.path.basename(step),
        "inlet() = Surface In BoundingBox %s;" % bbx(slab("x", x1)),
        "outlet() = Surface In BoundingBox %s;" % bbx(slab("x", x0)),
        "s1() = Surface In BoundingBox %s;" % bbx(slab("y", y0)),
        "s2() = Surface In BoundingBox %s;" % bbx(slab("y", y1)),
        "s3() = Surface In BoundingBox %s;" % bbx(slab("z", z0)),
        "s4() = Surface In BoundingBox %s;" % bbx(slab("z", z1)),
        "ship() = Surface In BoundingBox {-30, -30, -40, 30, 30, 40};",
        'Physical Surface("inlet") = {inlet()};',
        'Physical Surface("outlet") = {outlet()};',
        'Physical Surface("sides") = {s1(), s2(), s3(), s4()};',
        'Physical Surface("ship") = {ship()};',
        'Physical Volume("air") = {v()};',
        "Field[1] = Distance; Field[1].SurfacesList = {ship()}; Field[1].Sampling = 20;",
        "Field[2] = Threshold; Field[2].InField = 1; Field[2].SizeMin = %g; Field[2].SizeMax = %g; Field[2].DistMin = 1.0; Field[2].DistMax = 70;" % (h_ship, h_far),
        "Field[3] = Box; Field[3].VIn = 2.0; Field[3].VOut = %g; Field[3].XMin = -90; Field[3].XMax = 8; Field[3].YMin = -14; Field[3].YMax = 14; Field[3].ZMin = -32; Field[3].ZMax = 32; Field[3].Thickness = 30;" % h_far,
        "Field[4] = Min; Field[4].FieldsList = {2, 3};",
        "Background Field = 4;",
        "Mesh.MeshSizeExtendFromBoundary = 0; Mesh.MeshSizeFromPoints = 0; Mesh.MeshSizeFromCurvature = 0;",
        # 3D: plain Delaunay. The parallel HXT algorithm (10) hung in its improvement pass on this shape.
        "Mesh.Algorithm = 6; Mesh.Algorithm3D = 1; Mesh.Optimize = 1;",
        "Mesh.MshFileVersion = 2.2;",
    ]
    with open(geo, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("   wrote", os.path.basename(step), "and", os.path.basename(geo))
    if not run:
        return {"step": step, "geo": geo}
    exe = find_gmsh()
    if not exe:
        print("   gmsh not found: open the .geo in Gmsh, or set its path in the FEM preferences")
        return {"step": step, "geo": geo}
    # Gmsh cannot open paths with non-ASCII characters on Windows, so it works in a plain temporary folder
    import shutil
    import tempfile
    work = tempfile.mkdtemp(prefix="starship_gmsh_")
    for p in (step, geo):
        shutil.copy(p, work)
    tmp_msh = os.path.join(work, os.path.basename(msh))
    r = subprocess.run([exe, os.path.basename(geo), "-3", "-o", tmp_msh, "-nt", "8"], cwd=work,
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    log = ((r.stdout or "") + (r.stderr or "")).strip().splitlines()
    with open(os.path.join(out_dir, "fluid_%s.gmsh.log" % config), "w", encoding="utf-8") as f:
        f.write("\n".join(log) + "\n")
    keep = [t for t in log if ("Error" in t or "Warning" in t or "nodes" in t or "elements" in t or "Done meshing 3D" in t)]
    print("\n".join("   | " + t for t in keep[-14:]))
    if r.returncode != 0:
        print("   gmsh exited with code", r.returncode)
    if os.path.isfile(tmp_msh):
        shutil.copy(tmp_msh, msh)
    shutil.rmtree(work, ignore_errors=True)
    return {"step": step, "geo": geo, "msh": msh if os.path.isfile(msh) else None}
