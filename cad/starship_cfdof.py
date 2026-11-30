# -*- coding: utf-8 -*-
"""CfdOF analysis for the air flowing past the ship in its belly-flop attitude, and the OpenFOAM case made from it.

What it sets up (steady, incompressible, RANS k-omega SST):
  air box  X -160..90 m, Y +-90 m, Z +-100 m with the ship cut out of it (same box as starship_freecad.mesh_fluid)
  inlet    the X = +90 m face, uniform velocity (-71, 0, 0) m/s: the belly (+X side) meets the air first
  outlet   the X = -160 m face, static pressure 0 Pa (gauge)
  sides    the four remaining box faces, slip walls
  ship     every face of the vehicle, no-slip wall
  mesh     CfdOF's gmsh route (tetrahedra), 12 m far away, 0.35 m at the ship
  output   force coefficients on the ship (drag along the flow, reference area 468 m^2, reference length 9 m)

Run it inside FreeCAD's full program, not freecadcmd: CfdOF only loads when the GUI is up.
  Macro > Macros... > (this file) > Execute, or from a shell:
  FreeCAD.exe starship_cfdof.py          (set QT_QPA_PLATFORM=offscreen to keep the window hidden)

The case is written under ~/CfdOF/starship_bellyflop because OpenFOAM cannot work in a folder whose path has
spaces or non-ASCII characters. The FreeCAD document with the analysis is saved next to this script, in out/.
"""
import os

import FreeCAD as App
import Part

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()

CONFIG = "bellyflop"
U_INF = 71.0                 # m/s, the sink rate the cinematic shows in the belly-flop
AREA_REF = 468.0             # m^2, the reference area used in the catch simulator's sums (about 9 m x 52 m)
LENGTH_REF = 9.0             # m, body diameter
H_FAR = 12.0                 # m, largest cell
H_SHIP = 0.35                # m, cell size on the ship
TURB_INTENSITY = 1.0         # percent, at the inlet
TURB_LENGTH = 0.5            # m, at the inlet
ITERATIONS = 2000
CORES = 8

# CfdOF installs blueCFD-Core 2024-1 (OpenFOAM 12) by default. These stand in only while no OpenFOAM is installed,
# so that the dictionaries can still be written; the paths end up in Allmesh / Allrun and nowhere else.
STAND_IN_FOAM_DIR = r"C:\Program Files\blueCFD-Core-2024-1\OpenFOAM-12"
STAND_IN_RUNTIME = "BlueCFD2"

# Where to look for OpenFOAM when CfdOF's own search finds nothing: blueCFD-Core unpacked into the user folder.
FOAM_DIR_CANDIDATES = [os.path.join(os.path.expanduser("~"), "blueCFD-Core-2024-1", "OpenFOAM-12")]


def _geometry():
    """Load the geometry script that sits next to this one and return its namespace."""
    path = os.path.join(HERE, "starship_freecad.py")
    ns = {"__name__": "starship_freecad", "__file__": path}
    with open(path, encoding="utf-8") as f:
        exec(compile(f.read(), path, "exec"), ns)
    return ns


def make_fluid(geo, config=CONFIG):
    """The air volume: the box with the ship removed (millimetres, like the rest of the model)."""
    ship = geo["make_ship"](config)
    box_m, m, vec = geo["BOX"], geo["M"], geo["V"]
    (x0, x1), (y0, y1), (z0, z1) = box_m["x"], box_m["y"], box_m["z"]
    box = Part.makeBox((x1 - x0) * m, (y1 - y0) * m, (z1 - z0) * m, vec(x0, y0, z0))
    return box.cut(ship)


def classify_faces(shape, geo):
    """Sort the faces of the air volume into inlet / outlet / sides / ship by where they lie."""
    box_m, m = geo["BOX"], geo["M"]
    tol = 1.0                                                        # mm
    groups = {"inlet": [], "outlet": [], "sides": [], "ship": []}
    for i, face in enumerate(shape.Faces):
        bb = face.BoundBox
        name = "Face%d" % (i + 1)

        def flat(lo, hi, value):
            return abs(lo - value * m) < tol and abs(hi - value * m) < tol

        if flat(bb.XMin, bb.XMax, box_m["x"][1]):
            groups["inlet"].append(name)
        elif flat(bb.XMin, bb.XMax, box_m["x"][0]):
            groups["outlet"].append(name)
        elif any(flat(bb.YMin, bb.YMax, v) for v in box_m["y"]) or any(flat(bb.ZMin, bb.ZMax, v) for v in box_m["z"]):
            groups["sides"].append(name)
        else:
            groups["ship"].append(name)
    return groups


def output_dir(config=CONFIG, thermal=False):
    path = os.path.normpath(os.path.join(os.path.expanduser("~"), "CfdOF", "starship_" + config + ("_thermal" if thermal else "")))
    if not path.isascii() or " " in path:
        raise RuntimeError("OpenFOAM needs a case folder without spaces or non-ASCII characters: " + path)
    return path


T_INF = 293.0                # K, far-field temperature of the thermal variant
P_INF = 101325.0             # Pa, far-field pressure of the thermal variant


def build_analysis(doc, fluid_obj, groups, out_path, thermal=False):
    """Create the CfdOF objects. Returns them in a dict.

    thermal=True solves temperature as well: compressible air (perfect gas, Sutherland viscosity), adiabatic walls,
    absolute pressure, and gravity switched off so that the pressure field is not dominated by the hydrostatic
    gradient over the 200 m tall box."""
    from CfdOF import CfdAnalysis, CfdTools
    from CfdOF.Mesh import CfdMesh, CfdMeshRefinement
    from CfdOF.PostProcess import CfdReportingFunction
    from CfdOF.Solve import (CfdFluidBoundary, CfdFluidMaterial, CfdInitialiseFlowField, CfdPhysicsSelection,
                             CfdSolverFoam)
    Q = App.Units.Quantity

    analysis = CfdAnalysis.makeCfdAnalysis("CfdAnalysis")
    analysis.OutputPath = out_path
    CfdTools.setActiveAnalysis(analysis)

    physics = CfdPhysicsSelection.makeCfdPhysicsSelection()
    analysis.addObject(physics)
    physics.Time = "Steady"
    physics.Phase = "Single"
    physics.Flow = "NonIsothermal" if thermal else "Isothermal"
    if thermal:
        physics.gx, physics.gy, physics.gz = Q("0 m/s^2"), Q("0 m/s^2"), Q("0 m/s^2")
    physics.Turbulence = "RANS"
    physics.TurbulenceModel = "kOmegaSST"

    air = CfdFluidMaterial.makeCfdFluidMaterial("FluidProperties")
    analysis.addObject(air)
    if thermal:
        air.Material = {"Name": "Air", "Type": "Compressible", "Description": "Compressible air properties",
                        "MolarMass": "0.0289643897748887 kg/mol", "Cp": "1004.703 J/kg/K",
                        "SutherlandTemperature": "110.4 K", "SutherlandRefViscosity": "1.716e-5 kg/m/s",
                        "SutherlandRefTemperature": "273.15 K"}                       # CfdOF's AirCompressible card
    else:
        mat = dict(air.Material)
        mat.update({"Name": "Air", "Density": "1.20 kg/m^3", "DynamicViscosity": "1.80e-5 kg/m/s"})
        air.Material = mat

    def boundary(label, kind, subtype, faces):
        bc = CfdFluidBoundary.makeCfdFluidBoundary(label)
        analysis.addObject(bc)
        bc.BoundaryType = kind
        bc.BoundarySubType = subtype
        bc.ShapeRefs = [(fluid_obj, tuple(faces))]
        return bc

    inlet = boundary("inlet", "inlet", "uniformVelocityInlet", groups["inlet"])
    inlet.VelocityIsCartesian = True
    inlet.Ux, inlet.Uy, inlet.Uz = Q("%g m/s" % -U_INF), Q("0 m/s"), Q("0 m/s")
    inlet.TurbulenceInletSpecification = "intensityAndLengthScale"
    inlet.TurbulenceIntensityPercentage = TURB_INTENSITY
    inlet.TurbulenceLengthScale = Q("%g m" % TURB_LENGTH)

    outlet = boundary("outlet", "outlet", "staticPressureOutlet", groups["outlet"])
    outlet.Pressure = Q("%g Pa" % (P_INF if thermal else 0.0))

    sides = boundary("sides", "wall", "slipWall", groups["sides"])
    ship = boundary("ship", "wall", "fixedWall", groups["ship"])
    if thermal:
        inlet.Temperature = Q("%g K" % T_INF)
        outlet.Temperature = Q("%g K" % T_INF)
        for wall in (sides, ship):
            wall.ThermalBoundaryType = "zeroGradient"                                 # adiabatic

    init = CfdInitialiseFlowField.makeCfdInitialFlowField()
    analysis.addObject(init)
    init.PotentialFlow = True                 # velocity field from a potential-flow solve
    init.PotentialFlowP = False
    init.Pressure = Q("%g Pa" % (P_INF if thermal else 0.0))   # CfdOF takes the starting p from here, not from the outlet
    init.Temperature = Q("%g K" % T_INF)
    init.UseOutletPValue = True
    init.BoundaryP = outlet
    init.UseInletTurbulenceValues = True
    init.BoundaryTurb = inlet

    mesh = CfdMesh.makeCfdMesh("FluidMesh")
    analysis.addObject(mesh)
    mesh.Part = fluid_obj
    mesh.MeshUtility = "gmsh"
    mesh.ElementDimension = "3D"
    mesh.CharacteristicLengthMax = Q("%g m" % H_FAR)
    mesh.ConvertToDualMesh = False

    refine = CfdMeshRefinement.makeCfdMeshRefinement(mesh, "ShipSurface")
    refine.Internal = False
    refine.RelativeLength = H_SHIP / H_FAR
    refine.ShapeRefs = [(fluid_obj, tuple(groups["ship"]))]

    solver = CfdSolverFoam.makeCfdSolverFoam()
    analysis.addObject(solver)
    solver.MaxIterations = ITERATIONS
    solver.SteadyWriteInterval = 200
    solver.ConvergenceTol = 1e-4
    solver.Parallel = True
    solver.ParallelCores = CORES

    forces = CfdReportingFunction.makeCfdReportingFunction("ShipForces")
    analysis.addObject(forces)
    forces.ReportingFunctionType = "ForceCoefficients"
    forces.Patch = ship
    forces.ReferenceDensity = Q("1.2 kg/m^3")
    forces.Drag = App.Vector(-1, 0, 0)        # along the flow
    forces.Lift = App.Vector(0, 0, 1)         # toward the nose
    forces.MagnitudeUInf = Q("%g m/s" % U_INF)
    forces.LengthRef = Q("%g m" % LENGTH_REF)
    forces.AreaRef = Q("%g m^2" % AREA_REF)

    doc.recompute()
    return {"analysis": analysis, "physics": physics, "air": air, "inlet": inlet, "outlet": outlet, "sides": sides,
            "ship": ship, "init": init, "mesh": mesh, "refine": refine, "solver": solver, "forces": forces}


def openfoam_found():
    """True when CfdOF can find an OpenFOAM installation on this machine.
    If its own search fails, the folders in FOAM_DIR_CANDIDATES are tried and the first that works is stored in
    CfdOF's settings."""
    from CfdOF import CfdTools

    def ok():
        try:
            return bool(CfdTools.getFoamDir()) and bool(CfdTools.getFoamRuntime())
        except Exception:
            return False

    if ok():
        return True
    for path in FOAM_DIR_CANDIDATES:
        if os.path.isdir(path):
            CfdTools.setFoamDir(path)
            if ok():
                return True
            CfdTools.setFoamDir("")
    return False


def mpi_available():
    """True when an mpiexec can be found; without one the solver has to run on a single core."""
    import glob
    import shutil
    from CfdOF import CfdTools
    if shutil.which("mpiexec"):
        return True
    try:
        root = os.path.dirname(CfdTools.getFoamDir())
    except Exception:
        return False
    return bool(glob.glob(os.path.join(root, "ThirdParty-*", "platforms", "*", "MS-MPI*", "bin", "mpiexec.exe")))


def use_delaunay(mesh_case_dir):
    """CfdOF's gmsh template asks for the HXT 3D algorithm, which never finishes its improvement pass on this
    geometry (Gmsh 4.15, stopped after 7 minutes). Switch the written .geo files to plain Delaunay.
    Writing the mesh again from the CfdOF task panel puts HXT back, so run this script instead."""
    folder = os.path.join(mesh_case_dir, "gmsh")
    changed = []
    for name in os.listdir(folder):
        if name.endswith(".geo"):
            path = os.path.join(folder, name)
            with open(path, encoding="utf-8") as f:
                text = f.read()
            if "Mesh.Algorithm3D = 10;" in text:
                with open(path, "w", encoding="utf-8", newline="\n") as f:
                    f.write(text.replace("Mesh.Algorithm3D = 10;", "Mesh.Algorithm3D = 1;"))
                changed.append(name)
    print("3D algorithm set to Delaunay in:", changed)
    return changed


def write_case(objs):
    """Write CfdOF's meshCase and case folders. Returns (found, mesh_dir, case_dir)."""
    from CfdOF import CfdTools
    from CfdOF.Mesh import CfdMeshTools
    from CfdOF.Solve import CfdCaseWriterFoam

    found = openfoam_found()
    if found and not mpi_available():
        objs["solver"].Parallel = False
        print("no mpiexec found: the case is written for a single core")
    saved = (CfdTools.getFoamDir, CfdTools.getFoamRuntime)
    if not found:
        CfdTools.getFoamDir = lambda: STAND_IN_FOAM_DIR
        CfdTools.getFoamRuntime = lambda: STAND_IN_RUNTIME
    try:
        mesher = CfdMeshTools.CfdMeshTools(objs["mesh"])
        mesher.writeMesh()
        use_delaunay(mesher.mesh_case_dir)
        writer = CfdCaseWriterFoam.CfdCaseWriterFoam(objs["analysis"])
        writer.writeCase()
    finally:
        CfdTools.getFoamDir, CfdTools.getFoamRuntime = saved
    return found, mesher.mesh_case_dir, writer.case_folder


def build_case(config=CONFIG, doc_name="StarshipCFD", save=True, thermal=False):
    geo = _geometry()
    doc = App.newDocument(doc_name)
    fluid_obj = doc.addObject("Part::Feature", "Fluid")
    fluid_obj.Shape = make_fluid(geo, config)
    doc.recompute()
    groups = classify_faces(fluid_obj.Shape, geo)
    print("faces:", {k: len(v) for k, v in groups.items()}, "of", len(fluid_obj.Shape.Faces))
    if not all(groups.values()):
        raise RuntimeError("a boundary came out empty: %r" % {k: len(v) for k, v in groups.items()})

    out_path = output_dir(config, thermal)
    objs = build_analysis(doc, fluid_obj, groups, out_path, thermal)
    found, mesh_dir, case_dir = write_case(objs)
    print("OpenFOAM installation found:", found)
    print("mesh case:", mesh_dir)
    print("case     :", case_dir)

    fcstd = None
    if save:
        os.makedirs(os.path.join(HERE, "out"), exist_ok=True)
        fcstd = os.path.join(HERE, "out", "starship_cfd_%s%s.FCStd" % (config, "_thermal" if thermal else ""))
        doc.saveAs(fcstd)
        print("document :", fcstd)
    return {"doc": doc, "objs": objs, "groups": groups, "openfoam": found, "mesh_dir": mesh_dir,
            "case_dir": case_dir, "fcstd": fcstd}


if __name__ == "__main__":
    build_case()
