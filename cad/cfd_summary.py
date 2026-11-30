# -*- coding: utf-8 -*-
"""Collects the two OpenFOAM runs into what the report and the video use:
  cad/out/cfd_result/summary.json      numbers read from the force history and the logs (nothing typed by hand)
  cad/out/cfd_result/flow_speed.png    speed on the y = 0 cut of the fine run
  cad/out/cfd_result/flow_cp.png       pressure coefficient on the same cut
and copies them to video/assets/. Run with a Python that has numpy and matplotlib, e.g. FreeCAD's bin/python.exe.
"""
import json
import math
import os
import re
import shutil
import statistics as st

import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.tri import Triangulation

HOME = os.path.expanduser("~")
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out", "cfd_result")
ASSETS = os.path.join(HERE, "..", "video", "assets")
RUNS = {"coarse": os.path.join(HOME, "CfdOF", "starship_bellyflop", "case"),
        "fine": os.path.join(HOME, "CfdOF", "starship_bellyflop_fine", "case")}
U_INF, RHO, AREA, MASS, G0 = 71.0, 1.2, 468.0, 120e3, 9.81


def find(root, name):
    for d, _, files in os.walk(root):
        if name in files:
            return os.path.join(d, name)
    return None


def read(path):
    with open(path, encoding="latin1") as f:
        return f.read()


def summarise(case):
    rows = [[float(x) for x in l.split()] for l in read(find(os.path.join(case, "postProcessing"), "forceCoeffs.dat")).splitlines()
            if l.strip() and not l.startswith("#")]
    last = rows[-1][0]
    tail = [r for r in rows if r[0] >= max(500, last / 3)]            # the statistically steady part
    cd = [r[2] for r in tail]
    log = read(os.path.join(case, "log.foamRun"))
    check = find(case, "log.checkMesh") or find(os.path.join(case, "..", "meshCase"), "log.checkMesh")
    check = read(check)
    yp = re.search(r"patch ship y\+ : min = ([\d.e+-]+), max = ([\d.e+-]+), average = ([\d.e+-]+)", read(os.path.join(case, "log.yPlus")))
    p_res = [float(x) for x in re.findall(r"Solving for p, Initial residual = ([\d.e+-]+)", log)]
    n_corr = len(p_res) // max(1, len(re.findall(r"^Time = ", log, flags=re.M)))
    first_p = p_res[-n_corr:][0] if n_corr else p_res[-1]
    cd_mean = st.mean(cd)
    return {
        "cells": int(re.search(r"cells:\s+(\d+)", check).group(1)),
        "maxNonOrtho": float(re.search(r"non-orthogonality Max: ([\d.]+)", check).group(1)),
        "meshOk": "Mesh OK" in check,
        "cores": int(re.search(r"nProcs : (\d+)", log).group(1)),
        "iterations": int(last),
        "minutes": float(re.findall(r"ExecutionTime = ([\d.]+) s", log)[-1]) / 60.0,
        "averagedFrom": int(tail[0][0]),
        "cd": cd_mean, "cdMin": min(cd), "cdMax": max(cd), "cdSd": st.pstdev(cd),
        "cl": st.mean(r[3] for r in tail), "cm": st.mean(r[1] for r in tail),
        "yPlusMin": float(yp.group(1)), "yPlusMax": float(yp.group(2)), "yPlusAvg": float(yp.group(3)),
        "pInitialResidual": first_p,
        "dragMN": 0.5 * RHO * U_INF ** 2 * AREA * cd_mean / 1e6,
        "terminalSpeed": math.sqrt(2 * MASS * G0 / (RHO * cd_mean * AREA)),
        "history": [[int(r[0]), round(r[2], 4)] for r in rows[::5] if r[0] >= 5],
    }


def cut_images(case):
    tok = read(find(os.path.join(case, "postProcessing"), "cutPlane.vtk")).split()
    i = tok.index("POINTS"); n = int(tok[i + 1])
    pts = np.array(tok[i + 3:i + 3 + 3 * n], dtype=float).reshape(n, 3)
    i = tok.index("POLYGONS"); m = int(tok[i + 1]); size = int(tok[i + 2])
    raw = np.array(tok[i + 3:i + 3 + size], dtype=int)
    tris, k = [], 0
    for _ in range(m):
        c = raw[k]; ids = raw[k + 1:k + 1 + c]; k += c + 1
        for j in range(1, c - 1):
            tris.append((ids[0], ids[j], ids[j + 1]))

    def field(name, comps):
        j = tok.index(name); cnt = int(tok[j + 2])
        return np.array(tok[j + 4:j + 4 + comps * cnt], dtype=float).reshape(cnt, comps)

    speed = np.linalg.norm(field("U", 3), axis=1)
    cp = field("p", 1)[:, 0] / (0.5 * U_INF ** 2)
    tri = Triangulation(pts[:, 0], pts[:, 2], np.array(tris))
    plt.rcParams["font.family"] = ["Malgun Gothic", "DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False
    for name, val, cmap, lim, label in (("flow_speed", speed, "viridis", (0, 100), "m/s"), ("flow_cp", cp, "RdBu_r", (-1.5, 1.5), "Cp")):
        fig, ax = plt.subplots(figsize=(8.8, 5.6), dpi=100, facecolor="#0d1217")
        ax.set_facecolor("#0d1217")
        h = ax.tripcolor(tri, np.clip(val, *lim), shading="gouraud", cmap=cmap, vmin=lim[0], vmax=lim[1])
        ax.set_aspect("equal"); ax.set_xlim(-110, 50); ax.set_ylim(-52, 52)
        ax.tick_params(colors="#93a1ac", labelsize=11); ax.set_xlabel("x (m)", color="#93a1ac", fontsize=12); ax.set_ylabel("z (m)", color="#93a1ac", fontsize=12)
        for s in ax.spines.values():
            s.set_color("#33404b")
        cb = fig.colorbar(h, ax=ax, fraction=0.04, pad=0.025); cb.set_label(label, color="#93a1ac", fontsize=12); cb.ax.tick_params(colors="#93a1ac", labelsize=11)
        fig.tight_layout()
        fig.savefig(os.path.join(OUT, name + ".png"), facecolor=fig.get_facecolor())
        plt.close(fig)
    return {"points": n, "speedMax": float(speed.max()), "cpMin": float(cp.min()), "cpMax": float(cp.max())}


def main():
    os.makedirs(OUT, exist_ok=True)
    data = {"uInf": U_INF, "rho": RHO, "areaRef": AREA, "massRef": MASS}
    for name, case in RUNS.items():
        data[name] = summarise(case)
    data["cut"] = cut_images(RUNS["fine"])
    with open(os.path.join(OUT, "summary.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    shutil.copy(find(os.path.join(RUNS["fine"], "postProcessing"), "forceCoeffs.dat"), os.path.join(OUT, "forceCoeffs_fine.dat"))
    shutil.copy(os.path.join(RUNS["fine"], "log.foamRun"), os.path.join(OUT, "log.foamRun_fine.txt"))
    shutil.copy(os.path.join(RUNS["fine"], "log.checkMesh"), os.path.join(OUT, "log.checkMesh_fine.txt"))
    for name in ("summary.json", "flow_speed.png", "flow_cp.png"):
        shutil.copy(os.path.join(OUT, name), os.path.join(ASSETS, "cfd_" + name if name == "summary.json" else name))
    for name in ("coarse", "fine"):
        d = {k: (round(v, 4) if isinstance(v, float) else v) for k, v in data[name].items() if k != "history"}
        print(name, d)
    print("cut", data["cut"])


if __name__ == "__main__":
    main()
