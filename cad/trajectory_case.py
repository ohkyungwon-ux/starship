# -*- coding: utf-8 -*-
"""Quasi-steady OpenFOAM run along the cinematic's 40-second path.

The path itself is keyframe animation (cad/out/trajectory.json, written by tools/dump_trajectory.js). At a handful of
its moments the attitude and pace give a relative wind in the vehicle's own axes; this script solves the steady flow
for each of those winds, one after the other in a single run: the far-field velocity is a table over the iteration
count that ramps to the next wind and then holds it, and the field is written at the end of every hold.

What this is not: there is no vehicle motion in the solver. The turning rate during the flip, the engine plumes and
the tower are left out, the flaps stay in their belly-flop position, and no force is fed back into the path.

  python cad/trajectory_case.py prepare     case in ~/CfdOF/starship_trajectory/case, plus 1_mesh.bat and 2_solve.bat
  (run 1_mesh.bat)
  python cad/trajectory_case.py patches     mark `ship` as a wall
  (run 2_solve.bat)
  python cad/trajectory_case.py collect     results case with one time folder per path moment, and the force table

Add `jet` to every command for the variant with the three centre engines (case in ~/CfdOF/starship_trajectory_jet,
mesh from `cad/trajectory_mesh.py jet`). Each nozzle exit blows a jet whose strength follows that engine's throttle in
the animation, so the engines come on one after the other and go out one by one, and extra moments are solved just
before and after every start and shut-down. The jet is a stand-in, not a rocket exhaust: air at ambient density, with
the speed that gives the same thrust, V = sqrt(throttle * thrust / (rho * exit area)). The real exhaust is hot,
supersonic and far less dense; what carries over is its momentum, and with it roughly how it drags the surrounding air
along. The thrust itself is not part of the force table (the exits are not part of the `ship` patch).
"""
import json
import math
import os
import re
import shutil
import sys

JET = "jet" in sys.argv[2:]
HOME = os.path.expanduser("~")
HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HOME, "CfdOF", "starship_bellyflop", "case")              # dictionaries written by CfdOF
ROOT = os.path.join(HOME, "CfdOF", "starship_trajectory_jet" if JET else "starship_trajectory")
DST = os.path.join(ROOT, "case")
RES = os.path.join(ROOT, "results")
MSH = os.path.join(HERE, "out", "fluid_traj_jet.msh" if JET else "fluid_traj.msh")
MSH_NAME = os.path.basename(MSH)
FORCES = os.path.join(HERE, "out", "cfd_result", "trajectory_forces_jet.json" if JET else "trajectory_forces.json")
TRAJ = os.path.join(HERE, "out", "trajectory.json")
FOAM = os.path.join(HOME, "blueCFD-Core-2024-1")
CORES = 16
if JET:
    # s along the path. The engines start at 9.85, 10.25 and 10.65 s (each over 0.5 s) and stop at 20.65, 27.55 and
    # 28.25 s (each over the 0.3 s before): a moment before the first start, one between every two starts, and one on
    # either side of every stop
    STATE_TIMES = [0, 9.8, 10.2, 10.6, 11.2, 12, 13, 14, 15, 16, 17, 18, 20, 20.3, 20.7, 22, 24, 26, 27.2, 27.6, 27.9]
    ZERO_TIMES = (28.3, 40)                                                   # nothing blows and nothing moves from here on
else:
    STATE_TIMES = [0, 10, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24, 26]         # s along the path
    ZERO_TIMES = (27.3, 40)
NOZZLES = 3 if JET else 0
JET_THRUST, JET_AREA = 2.3e6, math.pi * 0.65 ** 2                             # N per engine at full throttle (published, rounded); m2
JET_TI, JET_L = 0.05, 0.13                                                    # turbulence of the jets: intensity, length scale (m)
STEP, RAMP = 320, 70                                                          # iterations per state, of which ramping
RHO, AREA, L_REF = 1.2, 468.0, 9.0
TURB_I, TURB_L, CMU = 0.01, 0.5, 0.09


def states():
    traj = json.load(open(TRAJ))
    out = []
    for t in STATE_TIMES:
        r = traj["rows"][int(round(t * traj["fps"]))]
        u = r["windBody"]
        v = math.sqrt(sum(c * c for c in u))
        k = 1.5 * (TURB_I * v) ** 2
        out.append({"t": t, "U": u, "speed": v, "aoaDeg": r["aoaDeg"], "noseDeg": r["noseDeg"], "phase": r["phase"],
                    "k": k, "omega": math.sqrt(k) / (CMU ** 0.25 * TURB_L)})
        if JET:
            thr = [max(0.0, min(1.0, float(x))) for x in r["throttle"]]
            jet = [math.sqrt(x * JET_THRUST / (RHO * JET_AREA)) for x in thr]   # m/s out of each nozzle
            out[-1].update({"throttle": thr, "jet": jet})
            for i, vj in enumerate(jet):
                kj = 1.5 * (JET_TI * vj) ** 2
                out[-1].update({"jetU%d" % i: [0.0, 0.0, -vj], "jetK%d" % i: kj, "jetOmega%d" % i: math.sqrt(kj) / (CMU ** 0.25 * JET_L)})
    return out, traj


def table(sts, key, fmt):
    """Value against iteration: ramp to each state over RAMP iterations, then hold it to the end of its STEP."""
    rows = ["(0 %s)" % fmt(sts[0][key]), "(%d %s)" % (STEP, fmt(sts[0][key]))]
    for i, s in enumerate(sts[1:], start=1):
        rows.append("(%d %s)" % (i * STEP + RAMP, fmt(s[key])))
        rows.append("(%d %s)" % ((i + 1) * STEP, fmt(s[key])))
    return "{ type table; values ( %s ); }" % " ".join(rows)


def header(cls, obj):
    return ("FoamFile\n{\n    format      ascii;\n    class       %s;\n    object      %s;\n}\n\n" % (cls, obj))


def sub(path, pattern, repl, count=1, flags=re.M):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    new, n = re.subn(pattern, repl, text, flags=flags)
    if n != count:
        raise RuntimeError("%s: expected %d match(es) of %r, found %d" % (path, count, pattern, n))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)


def prepare():
    sts, _ = states()
    if os.path.isdir(ROOT):
        shutil.rmtree(ROOT)
    os.makedirs(os.path.join(DST, "0"))
    os.makedirs(os.path.join(DST, "constant"))
    shutil.copytree(os.path.join(SRC, "system"), os.path.join(DST, "system"))
    for name in os.listdir(os.path.join(SRC, "constant")):
        p = os.path.join(SRC, "constant", name)
        if os.path.isfile(p):
            shutil.copy(p, os.path.join(DST, "constant", name))
    shutil.copy(MSH, os.path.join(ROOT, MSH_NAME))
    for name, text in (("turbulenceLib", '"libmomentumTransportModels"\n'), ("alphaDivScheme", "div(phi,alpha) Gauss vanLeer;\n"),
                       ("cAlpha", "cAlpha 1;\n")):
        path = os.path.join(DST, "system", name)
        if not os.path.isfile(path):
            with open(path, "w", newline="\n") as f:
                f.write(text)

    vec = lambda u: "(%g %g %g)" % tuple(u)
    num = lambda v: "%.6g" % max(v, 1e-8)
    s0 = sts[0]
    fields = {
        "U": ("volVectorField", "[0 1 -1 0 0 0 0]", "uniform " + vec(s0["U"]),
              "type uniformInletOutlet; phi phi; uniformInletValue %s; value uniform %s;" % (table(sts, "U", vec), vec(s0["U"])),
              "type noSlip;"),
        "p": ("volScalarField", "[0 2 -2 0 0 0 0]", "uniform 0",
              "type outletInlet; phi phi; outletValue uniform 0; value uniform 0;", "type zeroGradient;"),
        "k": ("volScalarField", "[0 2 -2 0 0 0 0]", "uniform " + num(s0["k"]),
              "type uniformInletOutlet; phi phi; uniformInletValue %s; value uniform %s;" % (table(sts, "k", num), num(s0["k"])),
              "type kqRWallFunction; value uniform %s;" % num(s0["k"])),
        "omega": ("volScalarField", "[0 0 -1 0 0 0 0]", "uniform " + num(s0["omega"]),
                  "type uniformInletOutlet; phi phi; uniformInletValue %s; value uniform %s;" % (table(sts, "omega", num), num(s0["omega"])),
                  "type omegaWallFunction; value uniform %s;" % num(s0["omega"])),
        "nut": ("volScalarField", "[0 2 -1 0 0 0 0]", "uniform 0", "type calculated; value uniform 0;", "type nutkWallFunction; value uniform 0;"),
    }
    # nozzle exits: velocity and turbulence follow the engine's throttle from state to state; a shut engine is a wall
    floor = lambda v: "%.6g" % max(v, 1e-6)
    nozzle = lambda i: {
        "U": "type uniformFixedValue; uniformValue %s; value uniform (0 0 0);" % table(sts, "jetU%d" % i, vec),
        "p": "type zeroGradient;",
        "k": "type uniformFixedValue; uniformValue %s; value uniform 1e-06;" % table(sts, "jetK%d" % i, floor),
        "omega": "type uniformFixedValue; uniformValue %s; value uniform 1;" % table(sts, "jetOmega%d" % i, floor),
        "nut": "type calculated; value uniform 0;"}
    for name, (cls, dims, internal, far, ship) in fields.items():
        entries = [("farfield", far), ("ship", ship)] + [("nozzle%d" % i, nozzle(i)[name]) for i in range(NOZZLES)]
        body = "".join("    %s\n    {\n        %s\n    }\n" % (patch, text.replace("; ", ";\n        ")) for patch, text in entries)
        with open(os.path.join(DST, "0", name), "w", encoding="utf-8", newline="\n") as f:
            f.write(header(cls, name) + "dimensions      %s;\n\ninternalField   %s;\n\nboundaryField\n{\n%s}\n" % (dims, internal, body))

    end = len(sts) * STEP
    cd = os.path.join(DST, "system", "controlDict")
    sub(cd, r"^endTime\s+\d+;", "endTime         %d;" % end)
    sub(cd, r"^writeInterval\s+\d+;", "writeInterval   %d;" % STEP)
    sub(cd, r"^purgeWrite\s+\d+;", "purgeWrite      0;")
    sub(cd, r"^writeFormat\s+\w+;", "writeFormat     binary;")
    sub(cd, r"\nfunctions\s*\{.*\Z", "\nfunctions\n{\n    forces\n    {\n        type            forces;\n        libs            (\"libforces.so\");\n"
        "        patches         ( ship );\n        rho             rhoInf;\n        rhoInf          %g;\n        CofR            ( 0 0 0 );\n"
        "        log             false;\n        writeControl    timeStep;\n        writeInterval   1;\n    }\n}\n" % RHO, flags=re.S)
    # the run must not stop early when one state happens to converge
    sub(os.path.join(DST, "system", "fvSolution"), r"residualControl\s*\{[^}]*\}", "")
    sub(os.path.join(DST, "system", "decomposeParDict"), r"^numberOfSubdomains\s+\d+;", "numberOfSubdomains  %d;" % CORES)

    head = "\r\n".join([
        "@echo off",
        "call %s\\setvars_OF12.bat" % FOAM,
        'FOR /F "tokens=* USEBACKQ" %%F IN (`dir /b %FOAM_LIBBIN%\\MS-MPI*`) DO (SET FOAM_MPI=%%F)',
        "set PATH=%FOAM_LIBBIN%\\%FOAM_MPI%;%PATH%",
        "cd /d %s" % DST, ""])
    step = lambda command, log, tag: "%s > %s 2>&1\r\necho %s_EXIT=%%ERRORLEVEL%%\r\n" % (command, log, tag)
    mp = "mpiexec -affinity -affinity_layout spr:P:L -np %d " % CORES
    with open(os.path.join(ROOT, "1_mesh.bat"), "w", newline="") as f:
        f.write(head + step("gmshToFoam ..\\" + MSH_NAME, "log.gmshToFoam", "GMSHTOFOAM"))
    with open(os.path.join(ROOT, "2_solve.bat"), "w", newline="") as f:
        f.write(head + step("checkMesh", "log.checkMesh", "CHECKMESH") + step("decomposePar -force", "log.decomposePar", "DECOMPOSE")
                + step(mp + "renumberMesh -overwrite -parallel", "log.renumberMesh", "RENUMBER")
                + step(mp + "foamRun -solver incompressibleFluid -parallel", "log.foamRun", "FOAMRUN")
                + step('reconstructPar -fields "(U p)"', "log.reconstructPar", "RECONSTRUCT"))
    json.dump({"states": sts, "step": STEP, "ramp": RAMP, "cores": CORES}, open(os.path.join(ROOT, "states.json"), "w"), indent=1)
    for s in sts:
        print("t %5.1f  wind %-26s speed %5.1f  aoa %6.1f  %-9s %s" % (s["t"], vec(s["U"]), s["speed"], s["aoaDeg"], s["phase"],
              ("jets m/s " + " ".join("%5.0f" % v for v in s["jet"])) if JET else ""))
    print("prepared", DST, "| iterations", end)


def patches():
    path = os.path.join(DST, "constant", "polyMesh", "boundary")
    with open(path, encoding="utf-8") as f:
        text = f.read()
    found = re.findall(r"^\s{4}(\w+)\s*\n\s{4}\{", text, flags=re.M)
    text, n = re.subn(r"(^\s{4}ship\s*\n\s{4}\{\s*\n\s*type\s+)patch;", r"\1wall;", text, flags=re.M)
    if n != 1 or sorted(found) != sorted(["farfield", "ship"] + ["nozzle%d" % i for i in range(NOZZLES)]):
        raise RuntimeError("unexpected patches: %s" % found)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("patches:", found, "-> ship is a wall")


def collect():
    """Results case: the mesh once, and for every path moment a time folder (named by the path time in seconds) holding
    U and p. Two zero fields close the series, at the catch and at the end, where the vehicle no longer moves."""
    info = json.load(open(os.path.join(ROOT, "states.json")))
    sts = info["states"]                                   # the winds the run was actually given
    if os.path.isdir(RES):
        shutil.rmtree(RES)
    os.makedirs(os.path.join(RES, "constant"))
    shutil.copytree(os.path.join(DST, "constant", "polyMesh"), os.path.join(RES, "constant", "polyMesh"))
    shutil.copytree(os.path.join(DST, "system"), os.path.join(RES, "system"))
    for i, s in enumerate(sts):
        src = os.path.join(DST, str((i + 1) * info["step"]))
        # ParaView's reader passes over a folder named 0: the first state is also written as 0.5
        for stamp in (["0.5"] if i == 0 else []) + ["%g" % s["t"]]:
            dst = os.path.join(RES, stamp)
            os.makedirs(dst)
            for name in ("U", "p"):
                shutil.copy(os.path.join(src, name), os.path.join(dst, name))
    calc = lambda zero: "".join("    %s { type calculated; value uniform %s; }\n" % (patch, zero)
                                for patch in ["farfield", "ship"] + ["nozzle%d" % i for i in range(NOZZLES)])
    for t in ZERO_TIMES:
        dst = os.path.join(RES, "%g" % t)
        os.makedirs(dst)
        for name, cls, dims, zero in (("U", "volVectorField", "[0 1 -1 0 0 0 0]", "(0 0 0)"), ("p", "volScalarField", "[0 2 -2 0 0 0 0]", "0")):
            with open(os.path.join(dst, name), "w", newline="\n") as f:
                f.write(header(cls, name) + "dimensions      %s;\n\ninternalField   uniform %s;\n\nboundaryField\n{\n%s}\n"
                        % (dims, zero, calc(zero)))
    open(os.path.join(RES, "case.foam"), "a").close()

    # forces on the vehicle, averaged over the last 80 iterations of every hold
    found = [os.path.join(d, f) for d, _, files in os.walk(os.path.join(DST, "postProcessing")) for f in files
             if f.startswith("forces") and f.endswith(".dat")]
    path = max(found, key=os.path.getsize)                 # a restarted run leaves several; take the full one
    rows = {}
    for line in open(path, encoding="latin1"):
        if line.startswith("#") or not line.strip():
            continue
        v = [float(x) for x in re.findall(r"[-+]?\d+\.?\d*(?:[eE][-+]?\d+)?", line)]
        rows[int(round(v[0]))] = v[1:]
    table_out = []
    for i, s in enumerate(sts):
        end = (i + 1) * info["step"]
        sel = [rows[k] for k in range(end - 79, end + 1) if k in rows]
        mean = [sum(c) / len(sel) for c in zip(*sel)]
        # forces.dat: pressure force (3), viscous force (3), [porous (3)], then moments in the same order
        ncomp = len(mean) // 2
        force = [mean[j] + mean[3 + j] for j in range(3)]
        moment = [mean[ncomp + j] + mean[ncomp + 3 + j] for j in range(3)]
        # with the vehicle all but stopped there is no wind to take the drag along, and no coefficient
        still = s["speed"] < 1.0
        q = 0.5 * RHO * max(s["speed"], 1.0) ** 2
        w = [0.0, 0.0, 0.0] if still else [c / s["speed"] for c in s["U"]]
        drag = sum(force[j] * w[j] for j in range(3))                           # along the relative wind
        # across the wind in the plane of the flip, along (w_z, 0, -w_x): positive is toward the nose in the belly-flop
        side = force[0] * w[2] - force[2] * w[0]
        per_it = [sum((r[j] + r[3 + j]) * w[j] for j in range(3)) for r in sel]
        spread = (max(per_it) - min(per_it)) / max(abs(drag), 1e-9)             # how much the drag still moves at the end
        table_out.append({"t": s["t"], "speed": s["speed"], "aoaDeg": s["aoaDeg"], "phase": s["phase"], "windBody": s["U"],
                          "forceBody": force, "momentBody": moment, "dragN": drag, "crossN": side,
                          "cd": drag / (q * AREA), "cc": side / (q * AREA), "cmY": moment[1] / (q * AREA * L_REF), "samples": len(sel), "dragSpread": spread})
        if JET:
            table_out[-1].update({"throttle": s["throttle"], "jet": s["jet"]})
        print("t %5.1f  V %5.1f  aoa %6.1f  drag %8.3f MN  cross %8.3f MN  Cd %6.3f  Cc %6.3f  CmY %6.3f  spread %4.1f%%"
              % (s["t"], s["speed"], s["aoaDeg"], drag / 1e6, side / 1e6, table_out[-1]["cd"], table_out[-1]["cc"], table_out[-1]["cmY"],
                 100 * spread))
    out = os.path.join(HERE, "out", "cfd_result")
    os.makedirs(out, exist_ok=True)
    json.dump({"rho": RHO, "areaRef": AREA, "lengthRef": L_REF, "step": info["step"], "states": table_out, "zeroTimes": list(ZERO_TIMES),
               "jetThrust": JET_THRUST if JET else None, "jetArea": JET_AREA if JET else None},
              open(FORCES, "w"), indent=1)
    print("results case", RES)


if __name__ == "__main__":
    {"prepare": prepare, "patches": patches, "collect": collect}[sys.argv[1]]()
