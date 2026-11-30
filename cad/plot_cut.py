# Draws the y = 0 cut of the OpenFOAM result (legacy VTK polydata written by cutPlaneSurface) with matplotlib.
import sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.tri import Triangulation

src, out = sys.argv[1], sys.argv[2]
tok = open(src, encoding="latin1").read().split()
i = tok.index("POINTS"); n = int(tok[i + 1])
pts = np.array(tok[i + 3:i + 3 + 3 * n], dtype=float).reshape(n, 3)
i = tok.index("POLYGONS"); m = int(tok[i + 1]); size = int(tok[i + 2])
raw = np.array(tok[i + 3:i + 3 + size], dtype=int)
tris, k = [], 0
for _ in range(m):
    c = raw[k]; ids = raw[k + 1:k + 1 + c]; k += c + 1
    for j in range(1, c - 1):
        tris.append((ids[0], ids[j], ids[j + 1]))
tris = np.array(tris)


def field(name, comps):
    j = tok.index(name)
    cnt = int(tok[j + 2])
    return np.array(tok[j + 4:j + 4 + comps * cnt], dtype=float).reshape(cnt, comps)


mode = "POINT_DATA" if "POINT_DATA" in tok else "CELL_DATA"
U = field("U", 3); p = field("p", 1)[:, 0]
speed = np.linalg.norm(U, axis=1)
print("points", n, "polygons", m, "data on", mode, "| speed min/max %.1f / %.1f m/s | p min/max %.0f / %.0f m2/s2" % (speed.min(), speed.max(), p.min(), p.max()))
tri = Triangulation(pts[:, 0], pts[:, 2], tris)
if mode != "POINT_DATA":
    raise SystemExit("expected point data")

plt.rcParams["font.family"] = ["Malgun Gothic", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False
fig, axes = plt.subplots(1, 2, figsize=(19.2, 8.6), dpi=100, facecolor="#0c1116")
cp = p / (0.5 * 71.0 ** 2)
for ax, val, title, cmap, lim, label in (
        (axes[0], speed, "속력 |U|  (y = 0 단면, 2,000회째)", "viridis", (0, 100), "m/s"),
        (axes[1], cp, "압력 계수 Cp", "RdBu_r", (-1.5, 1.5), "Cp")):
    ax.set_facecolor("#0c1116")
    h = ax.tripcolor(tri, np.clip(val, *lim), shading="gouraud", cmap=cmap, vmin=lim[0], vmax=lim[1])
    ax.set_aspect("equal"); ax.set_xlim(-110, 50); ax.set_ylim(-55, 55)
    ax.set_title(title, color="#e8edf1", fontsize=17, pad=12)
    ax.tick_params(colors="#93a1ac"); ax.set_xlabel("x (m)   ← 바람 방향", color="#93a1ac"); ax.set_ylabel("z (m), 기수 방향 ↑", color="#93a1ac")
    for s in ax.spines.values(): s.set_color("#33404b")
    cb = fig.colorbar(h, ax=ax, fraction=0.035, pad=0.02); cb.set_label(label, color="#93a1ac"); cb.ax.tick_params(colors="#93a1ac")
fig.suptitle("벨리플롭 자세 주변 유동: 정상 RANS k-ω SST, 유입 71 m/s, 사면체 23만 개 (1차 추정)", color="#e8edf1", fontsize=19)
fig.tight_layout(rect=(0, 0, 1, 0.95))
fig.savefig(out, facecolor=fig.get_facecolor())
print("saved", out)
