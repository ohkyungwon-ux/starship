#!/usr/bin/env python3
"""Quasi-steady flow around either stage along its catch, with OpenFOAM 2412 on Linux.

  python3 cad/linux/case.py booster|ship prepare <work folder>     the folder already holds mesh.msh
  bash <work folder>/run.sh <cores>                                (micromamba create -n of -c conda-forge openfoam=2412)
  python3 cad/linux/case.py booster|ship collect <work folder>     writes the force table and the mid-plane fields

Method, as in cad/trajectory_case.py: at a handful of moments the animation's attitude and pace give a relative wind in
the vehicle's own axes; the steady flow is solved for one after the other in a single run, the far-field velocity being a
table over the iteration count. The vehicle does not move in the solver, and no force is fed back into the path.
Incompressible k-omega SST; a jet is ambient air leaving the nozzle exit with the thrust of the engine. The booster comes in
at 235 m/s (Mach 0.7), where leaving out compressibility makes the drag too low; ground and tower are left out as well.
"""
import json
import math
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "out")
SYSTEM = os.path.join(OUT, "cfdof_bellyflop", "case", "system")              # numerics of the ship's first case
RHO, NU, CMU, JET_AREA = 1.2, 1.5e-5, 0.09, math.pi * 0.65 ** 2
TURB_I, TURB_L, JET_TI, JET_L = 0.01, 0.5, 0.05, 0.13
# the grid fins: loss across a lattice of thin vanes of 21 % solidity, about 0.5 dynamic heads over 0.5 m; next to nothing passes sideways
FIN_LOSS, FIN_BLOCK = 0.5 / 0.5, 20.0
VEHICLES = {
    "booster": {"traj": "trajectory_booster.json", "patch": "vehicle", "nozzles": 13, "thrust": 2.45e6, "step": 240, "ramp": 50, "area": math.pi * 4.5 ** 2,
                "times": [0, 4.9, 6.6, 8.0, 9.3, 10.4, 12.0, 13.4, 15, 18, 22, 26, 28.6], "forces": "booster_forces.json", "field": "booster_midplane"},
    # 10.6 s was solved before (cad/trajectory_case.py, another OpenFOAM and mesh run): here it checks this set-up against
    # that one. The others are the moments whose engines changed when the shut-downs were matched to the broadcast.
    "ship": {"traj": "trajectory.json", "patch": "ship", "nozzles": 3, "thrust": 2.3e6, "step": 320, "ramp": 70, "area": 468.0,
             "times": [0, 10.6, 13, 15, 16, 17, 18, 20, 22, 24, 25.2, 26, 27.2], "forces": "ship_forces_linux.json", "field": "ship_midplane"},
}


def states(v):
    traj = json.load(open(os.path.join(OUT, v["traj"])))
    out = []
    for t in v["times"]:
        r = traj["rows"][int(round(t * traj["fps"]))]
        u = r["windBody"]
        speed = math.sqrt(sum(c * c for c in u))
        k = 1.5 * (TURB_I * speed) ** 2
        jet = [math.sqrt(x * v["thrust"] / (RHO * JET_AREA)) for x in r["throttle"]]
        out.append({"t": t, "U": u, "speed": speed, "aoaDeg": r["aoaDeg"], "noseDeg": r["noseDeg"], "phase": r["phase"], "throttle": r["throttle"],
                    "k": k, "omega": math.sqrt(k) / (CMU ** 0.25 * TURB_L), "jet": jet})
    return out


def table(v, values):
    rows = ["(0 %s)" % values[0], "(%d %s)" % (v["step"], values[0])]
    for i, x in enumerate(values[1:], start=1):
        rows += ["(%d %s)" % (i * v["step"] + v["ramp"], x), "(%d %s)" % ((i + 1) * v["step"], x)]
    return "table ( %s )" % " ".join(rows)


def write(path, cls, body):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write("FoamFile\n{\n    version 2.0;\n    format ascii;\n    class %s;\n    object %s;\n}\n\n%s\n" % (cls, os.path.basename(path), body))


def prepare(name, work):
    v, sts = VEHICLES[name], states(VEHICLES[name])
    case = os.path.join(work, "case")
    shutil.rmtree(case, ignore_errors=True)
    vec, num = (lambda u: "(%g %g %g)" % tuple(u)), (lambda x: "%.6g" % max(x, 1e-6))
    s0, col = sts[0], lambda key, fmt: table(v, [fmt(s[key]) for s in sts])
    inout = lambda key, fmt: "type uniformInletOutlet; phi phi; uniformInletValue %s; value uniform %s;" % (col(key, fmt), fmt(s0[key]))
    fields = {
        "U": ("volVectorField", "[0 1 -1 0 0 0 0]", vec(s0["U"]), inout("U", vec), "type noSlip;"),
        "p": ("volScalarField", "[0 2 -2 0 0 0 0]", "0", "type outletInlet; phi phi; outletValue uniform 0; value uniform 0;", "type zeroGradient;"),
        "k": ("volScalarField", "[0 2 -2 0 0 0 0]", num(s0["k"]), inout("k", num), "type kqRWallFunction; value uniform %s;" % num(s0["k"])),
        "omega": ("volScalarField", "[0 0 -1 0 0 0 0]", num(s0["omega"]), inout("omega", num), "type omegaWallFunction; value uniform %s;" % num(s0["omega"])),
        "nut": ("volScalarField", "[0 2 -1 0 0 0 0]", "0", "type calculated; value uniform 0;", "type nutkWallFunction; value uniform 0;"),
    }

    def nozzle(i, f):
        kj = [1.5 * (JET_TI * s["jet"][i]) ** 2 for s in sts]
        fixed = lambda vals, first: "type uniformFixedValue; uniformValue %s; value uniform %s;" % (table(v, vals), first)
        return {"U": fixed([vec((0, 0, -s["jet"][i])) for s in sts], "(0 0 0)"), "p": "type zeroGradient;", "k": fixed([num(x) for x in kj], "1e-6"),
                "omega": fixed([num(math.sqrt(x) / (CMU ** 0.25 * JET_L)) for x in kj], "1"), "nut": "type calculated; value uniform 0;"}[f]
    for f, (cls, dims, internal, far, wall) in fields.items():
        patches = [("farfield", far), (v["patch"], wall)] + [("nozzle%d" % i, nozzle(i, f)) for i in range(v["nozzles"])]
        write(os.path.join(case, "0", f), cls, "dimensions %s;\ninternalField uniform %s;\nboundaryField\n{\n%s}" % (dims, internal, "".join("    %s { %s }\n" % p for p in patches)))
    write(os.path.join(case, "constant", "transportProperties"), "dictionary", "transportModel Newtonian;\nnu %g;" % NU)
    write(os.path.join(case, "constant", "turbulenceProperties"), "dictionary", "simulationType RAS;\nRAS { RASModel kOmegaSST; turbulence on; printCoeffs on; }")
    if name == "booster":
        write(os.path.join(case, "constant", "fvOptions"), "dictionary", """fins
{
    type explicitPorositySource;
    explicitPorositySourceCoeffs
    {
        selectionMode cellZone; cellZone fins; type DarcyForchheimer;
        d (0 0 0); f (%g %g %g);
        coordinateSystem { type cartesian; origin (0 0 0); rotation { type axes; e1 (1 0 0); e3 (0 0 1); } }
    }
}""" % (FIN_BLOCK, FIN_BLOCK, FIN_LOSS))
    text = open(os.path.join(SYSTEM, "fvSolution")).read()
    text = re.sub(r"residualControl\s*\{[^}]*\}", "", text)
    text = text.replace("nNonOrthogonalCorrectors 5;", "nNonOrthogonalCorrectors %d;" % (1 if name == "booster" else 2)).replace("relTol           0.01;\n        smoother         symGaussSeidel;", "relTol           0.05;\n        smoother         symGaussSeidel;")
    if name == "ship":                                                                 # broadside to the wind from the first step: held back harder
        text = re.sub(r"(U|k|omega)( +)0\.7;", r"\g<1>\g<2>0.5;", text)
    os.makedirs(os.path.join(case, "system"), exist_ok=True)
    open(os.path.join(case, "system", "fvSolution"), "w").write(text)
    shutil.copy(os.path.join(SYSTEM, "fvSchemes"), os.path.join(case, "system"))
    write(os.path.join(case, "system", "decomposeParDict"), "dictionary", "numberOfSubdomains 4;\nmethod simple;\nsimpleCoeffs { n (1 1 4); delta 0.001; }")
    write(os.path.join(case, "system", "controlDict"), "dictionary", """application simpleFoam;
startFrom latestTime; startTime 0; stopAt endTime; endTime %d; deltaT 1;
writeControl timeStep; writeInterval %d; purgeWrite 0; writeFormat binary; writePrecision 8; timePrecision 8; runTimeModifiable yes;
functions
{
    forces { type forces; libs ("libforces.so"); patches ( %s ); rho rhoInf; rhoInf %g; CofR (0 0 0); porosity %s; log false; writeControl timeStep; writeInterval 1; }
    cut { type surfaces; libs ("libsampling.so"); writeControl timeStep; writeInterval %d; surfaceFormat raw; interpolationScheme cellPoint; fields (U p);
          surfaces ( mid { type cuttingPlane; planeType pointAndNormal; pointAndNormalDict { point (0 0.01 0); normal (0 1 0); } interpolate true; } ); }
}""" % (len(sts) * v["step"], v["step"], v["patch"], RHO, "yes" if name == "booster" else "no", v["step"]))
    open(os.path.join(work, "run.sh"), "w").write("""#!/bin/bash
# usage: run.sh <cores>, with OpenFOAM 2412 active, e.g. micromamba run -n of bash run.sh 4
set -e
cd "$(dirname "$0")/case"
gmshToFoam ../mesh.msh > log.mesh
sed -i '/^    %s$/,/}/ s/patch;/wall;/' constant/polyMesh/boundary
renumberMesh -overwrite > log.renumber
checkMesh > log.check || true
sed -i "s/numberOfSubdomains .*/numberOfSubdomains $1;/; s/n (1 1 .*); d/n (1 1 $1); d/" system/decomposeParDict
potentialFoam -initialiseUBCs > log.potential
decomposePar -force > log.decompose
mpiexec -np $1 simpleFoam -parallel > log.solve
""" % v["patch"])
    json.dump(sts, open(os.path.join(work, "states.json"), "w"))
    for s in sts:
        print("t %5.1f  wind %-24s aoa %s  jets %s" % (s["t"], vec(s["U"]), s["aoaDeg"], " ".join("%.0f" % x for x in s["jet"])))


def force_rows(path):
    rows = {}
    for line in open(path):
        if line.strip() and not line.startswith("#"):
            x = [float(a) for a in re.findall(r"[-+]?\d+\.?\d*(?:[eE][-+]?\d+)?", line)]
            rows[int(round(x[0]))] = x[1:]
    return rows


def collect(name, work):
    import numpy as np
    from scipy.interpolate import LinearNDInterpolator
    v, sts, case = VEHICLES[name], json.load(open(os.path.join(work, "states.json"))), os.path.join(work, "case")
    rows = force_rows(os.path.join(case, "postProcessing", "forces", "0", "force.dat"))           # total, pressure, viscous[, porous]
    x0, x1, z0, z1, h = -40.0, 40.0, -110.0, 66.0, 1.0
    gx, gz = np.meshgrid(np.arange(x0, x1 + h / 2, h), np.arange(z0, z1 + h / 2, h))
    table_out, frames, still = [], [], np.zeros
    for i, s in enumerate(sts):
        end = (i + 1) * v["step"]
        if end not in rows:
            print("stopped before state", s["t"])
            break
        sel = np.array([rows[k][:3] for k in range(end - 79, end + 1)])
        f = sel.mean(0)
        w = np.array(s["U"]) / s["speed"]
        q = 0.5 * RHO * s["speed"] ** 2
        drag, side = float(f @ w), float(f[0] * w[2] - f[2] * w[0])
        per = sel @ w
        table_out.append({"t": s["t"], "speed": s["speed"], "aoaDeg": s["aoaDeg"], "noseDeg": s["noseDeg"], "phase": s["phase"], "windBody": s["U"], "throttle": s["throttle"],
                          "forceN": [round(float(c), 1) for c in f], "dragN": round(drag, 1), "sideN": round(side, 1), "cd": drag / (q * v["area"]), "dragSpread": float((per.max() - per.min()) / max(abs(drag), 1e-9))})
        d = os.path.join(case, "postProcessing", "cut", str(end))
        u = np.loadtxt(os.path.join(d, "U_mid.raw")); p = np.loadtxt(os.path.join(d, "p_mid.raw"))
        keep = (abs(u[:, 0]) < 60) & (u[:, 2] > -130) & (u[:, 2] < 85)
        val = LinearNDInterpolator(u[keep][:, [0, 2]], np.c_[u[keep][:, 3:6], RHO * p[keep][:, 3]])(np.c_[gx.ravel(), gz.ravel()])
        frames.append(np.nan_to_num(val).reshape(gx.shape + (4,)).astype(np.float32))
        print("t %5.1f  V %6.1f  aoa %6.1f  Cd %7.3f  drag %8.1f kN  moves %4.1f %%" % (s["t"], s["speed"], s["aoaDeg"] or 0, table_out[-1]["cd"], drag / 1e3, 100 * table_out[-1]["dragSpread"]))
    json.dump({"rho": RHO, "areaRef": v["area"], "step": v["step"], "jetThrust": v["thrust"], "jetArea": JET_AREA, "axes": "+z nose, +x scene +X when upright", "states": table_out},
              open(os.path.join(OUT, "cfd_result", v["forces"]), "w"), indent=1)
    np.savez_compressed(os.path.join(work, v["field"] + ".npz"), grid=[x0, x1, z0, z1, h], t=[s["t"] for s in table_out], f=np.array(frames))


if __name__ == "__main__":
    {"prepare": prepare, "collect": collect}[sys.argv[2]](sys.argv[1], os.path.abspath(sys.argv[3]))
