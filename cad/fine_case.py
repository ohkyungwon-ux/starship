# -*- coding: utf-8 -*-
"""OpenFOAM runs on the finer Gmsh mesh (cad/out/fluid_bellyflop.msh: 683,294 tetrahedra, wake refinement).

The dictionaries come from the cases CfdOF wrote; only the mesh differs. CfdOF's own gmsh route cannot express the
size fields of that mesh, so these cases are put together by hand:

  python cad/fine_case.py prepare [thermal]    copy 0/, constant/, system/ and the mesh; adjust iterations and cores
  (run 1_mesh.bat)                             gmshToFoam
  python cad/fine_case.py patches [thermal]    mark `ship` and `sides` as walls in constant/polyMesh/boundary
  (run 2_solve.bat)                            decompose, solve on 12 cores, reconstruct, cut plane, y+

Without `thermal`: dictionaries from ~/CfdOF/starship_bellyflop/case (incompressible, isothermal), case written to
~/CfdOF/starship_bellyflop_fine, started from a potential-flow field.

With `thermal`: dictionaries from ~/CfdOF/starship_bellyflop_thermal/case (compressible air, temperature solved,
adiabatic walls), case written to ~/CfdOF/starship_bellyflop_fine_thermal. The compressible solver diverged within
three iterations when started from a potential-flow field, so this case starts from the converged isothermal result
on the same mesh (run that one first).
"""
import os
import re
import shutil
import sys

HOME = os.path.expanduser("~")
HERE = os.path.dirname(os.path.abspath(__file__))
THERMAL = "thermal" in sys.argv[2:]
SRC = os.path.join(HOME, "CfdOF", "starship_bellyflop_thermal" if THERMAL else "starship_bellyflop", "case")
ROOT = os.path.join(HOME, "CfdOF", "starship_bellyflop_fine_thermal" if THERMAL else "starship_bellyflop_fine")
DST = os.path.join(ROOT, "case")
WARM_FROM = os.path.join(HOME, "CfdOF", "starship_bellyflop_fine", "case")
MSH = os.path.join(HERE, "out", "fluid_bellyflop.msh")
FOAM = os.path.join(HOME, "blueCFD-Core-2024-1")
CORES = 12
ITERATIONS = 800 if THERMAL else 1500
SOLVER = "fluid" if THERMAL else "incompressibleFluid"
FIELDS = "U p T" if THERMAL else "U p"
P_INF, T_INF, R_AIR = 101325.0, 293.0, 287.06
RHO_INF = P_INF / (R_AIR * T_INF)


def sub(path, pattern, repl):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    new, n = re.subn(pattern, repl, text, flags=re.M)
    if n != 1:
        raise RuntimeError("%s: expected one match of %r, found %d" % (path, pattern, n))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)


def prepare():
    if os.path.isdir(ROOT):
        shutil.rmtree(ROOT)
    os.makedirs(os.path.join(DST, "constant"))
    shutil.copytree(os.path.join(SRC, "0"), os.path.join(DST, "0"))
    shutil.copytree(os.path.join(SRC, "system"), os.path.join(DST, "system"))
    for name in os.listdir(os.path.join(SRC, "constant")):
        p = os.path.join(SRC, "constant", name)
        if os.path.isfile(p):
            shutil.copy(p, os.path.join(DST, "constant", name))
    shutil.copy(MSH, os.path.join(ROOT, "fluid_bellyflop.msh"))
    # CfdOF's Allrun writes these three include files before anything runs; do the same when it has not run yet.
    for name, text in (("turbulenceLib", '"libmomentumTransportModels"\n'), ("alphaDivScheme", "div(phi,alpha) Gauss vanLeer;\n"),
                       ("cAlpha", "cAlpha 1;\n")):
        path = os.path.join(DST, "system", name)
        if not os.path.isfile(path):
            with open(path, "w", newline="\n") as f:
                f.write(text)
    sub(os.path.join(DST, "system", "decomposeParDict"), r"^numberOfSubdomains\s+\d+;", "numberOfSubdomains  %d;" % CORES)
    sub(os.path.join(DST, "system", "controlDict"), r"^endTime\s+\d+;", "endTime         %d;" % ITERATIONS)
    sub(os.path.join(DST, "system", "controlDict"), r"^writeInterval\s+\d+;", "writeInterval   %d;" % (400 if THERMAL else 500))
    sub(os.path.join(DST, "system", "controlDict"), r"^purgeWrite\s+\d+;", "purgeWrite      1;")
    if THERMAL:
        warmstart()

    # setvars names the MPI library folder MS-MPI-10.1 while the files sit in MS-MPI-10.1.x; without the real name on
    # the PATH the solvers load the dummy (serial) Pstream library and refuse to run in parallel. CfdOF's Allrun.bat
    # applies the same correction.
    head = "\r\n".join([
        "@echo off",
        "call %s\\setvars_OF12.bat" % FOAM,
        'FOR /F "tokens=* USEBACKQ" %%F IN (`dir /b %FOAM_LIBBIN%\\MS-MPI*`) DO (SET FOAM_MPI=%%F)',
        "set PATH=%FOAM_LIBBIN%\\%FOAM_MPI%;%PATH%",
        "cd /d %s" % DST, ""])

    def step(command, log, tag):
        return "%s > %s 2>&1\r\necho %s_EXIT=%%ERRORLEVEL%%\r\n" % (command, log, tag)

    mp = "mpiexec -affinity -affinity_layout spr:P:L -np %d " % CORES
    with open(os.path.join(ROOT, "1_mesh.bat"), "w", newline="") as f:
        f.write(head + step("gmshToFoam ..\\fluid_bellyflop.msh", "log.gmshToFoam", "GMSHTOFOAM"))
    with open(os.path.join(ROOT, "2_solve.bat"), "w", newline="") as f:
        f.write(head
                + step("checkMesh", "log.checkMesh", "CHECKMESH")
                + step("decomposePar -force", "log.decomposePar", "DECOMPOSE")
                + step(mp + "renumberMesh -overwrite -parallel", "log.renumberMesh", "RENUMBER")
                + ("" if THERMAL else step(mp + "potentialFoam -initialiseUBCs -pName p -parallel", "log.potentialFoam", "POTENTIAL"))
                + step(mp + "foamRun -solver " + SOLVER + " -parallel", "log.foamRun", "FOAMRUN")
                + step("reconstructPar -latestTime", "log.reconstructPar", "RECONSTRUCT")
                + step('foamPostProcess -latestTime -func "cutPlaneSurface(point=(0 0 0), normal=(0 1 0), fields=(' + FIELDS + '))"',
                       "log.cutPlane", "CUTPLANE")
                + step("foamPostProcess -solver " + SOLVER + " -latestTime -func yPlus", "log.yPlus", "YPLUS"))
    print("prepared", DST)


def warmstart():
    """Start the thermal case from the isothermal result: velocity and turbulence fields are copied as they are, and
    the kinematic pressure p/rho of the incompressible solver becomes an absolute pressure, 101325 + rho_inf * p."""
    last = max((d for d in os.listdir(WARM_FROM) if d.isdigit()), key=int)
    src = os.path.join(WARM_FROM, last)
    for name in ("U", "k", "omega", "nut"):
        shutil.copy(os.path.join(src, name), os.path.join(DST, "0", name))
    with open(os.path.join(src, "p"), encoding="latin1") as f:
        text = f.read()
    m = re.search(r"internalField\s+nonuniform List<scalar>\s*\n(\d+)\s*\n\(\n(.*?)\n\)\s*\n;", text, flags=re.S)
    values = [P_INF + RHO_INF * float(v) for v in m.group(2).split()]
    if len(values) != int(m.group(1)):
        raise RuntimeError("pressure field: %d values, header says %s" % (len(values), m.group(1)))
    block = "internalField   nonuniform List<scalar> \n%d\n(\n%s\n)\n;" % (len(values), "\n".join("%.6f" % v for v in values))
    for name in ("p_rgh", "p"):
        path = os.path.join(DST, "0", name)
        with open(path, encoding="utf-8") as f:
            t = f.read()
        t, n = re.subn(r"internalField\s+uniform [\d.]+;", lambda _: block, t)
        if n != 1:
            raise RuntimeError(path + ": internalField not found")
        t = t.replace("$internalField", "uniform %g" % P_INF)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(t)
    print("warm start from", src, "| p range %.0f .. %.0f Pa" % (min(values), max(values)))


def patches():
    """gmshToFoam names the patches after the Gmsh groups but leaves them all as plain patches."""
    path = os.path.join(DST, "constant", "polyMesh", "boundary")
    with open(path, encoding="utf-8") as f:
        text = f.read()
    found = re.findall(r"^\s{4}(\w+)\s*\n\s{4}\{", text, flags=re.M)
    for name in ("ship", "sides"):
        text, n = re.subn(r"(^\s{4}%s\s*\n\s{4}\{\s*\n\s*type\s+)patch;" % name, r"\1wall;", text, flags=re.M)
        if n != 1:
            raise RuntimeError("patch %s not found as a plain patch (patches: %s)" % (name, found))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("patches:", found, "-> ship and sides are walls")


if __name__ == "__main__":
    {"prepare": prepare, "patches": patches}[sys.argv[1]]()
