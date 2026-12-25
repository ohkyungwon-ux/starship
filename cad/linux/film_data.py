# Packs the solved flow states for the film and the page: src/09_cfd_data.js.
#
#   python3 cad/linux/film_data.py <booster work folder> <ship work folder>
#
# For each vehicle: the forces at every solved state, and the air speed (relative to the vehicle) on the plane through its
# long axis, 1 m apart, as one strip of 8-bit grey tiles in a PNG. All of it was solved by case.py.
import base64, io, json, os, sys
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RES = os.path.join(ROOT, "cad", "out", "cfd_result")
BOX = {"booster": (-40, 40, -100, 60, 250.0), "ship": (-40, 40, -64, 64, 125.0)}      # x0 x1 z0 z1 (m), speed at white (m/s)


def load(p): return json.load(open(p))


def state(s, f):
    w = np.array(s["windBody"]) / max(s["speed"], 1e-9)
    return {"t": s["t"], "speed": round(s["speed"], 2), "aoa": round(s["aoaDeg"] or 0, 1), "wind": [round(float(w[0]), 4), round(float(w[2]), 4)],
            "dragN": round(float(np.dot(f, w))), "sideN": round(float(f[0] * w[2] - f[2] * w[0])), "cd": None if any(s.get("throttle") or []) else round(float(s["cd"]), 4)}


def solved(name, work, key):
    j, z = load(os.path.join(RES, key)), np.load(os.path.join(work, fields(work) + ".npz"))
    x0, x1, z0, z1, h = z["grid"]
    bx = BOX[name]
    ix, iz = slice(int(bx[0] - x0), int(bx[1] - x0) + 1), slice(int(bx[2] - z0), int(bx[3] - z0) + 1)
    keep = list(zip(j["states"], z["f"]))
    return [state(s, s["forceN"]) for s, _ in keep], [(s["t"], np.hypot(np.hypot(f[..., 0], f[..., 1]), f[..., 2])[iz, ix]) for s, f in keep]


def fields(work): return [n[:-4] for n in os.listdir(work) if n.endswith(".npz")][0]


def ship(work):
    forces, frames = solved("ship", work, "ship_forces_linux.json")
    # nothing changes in the fall from 0 s until the engines light at 10.2 s: the first state holds that long
    return forces[:1] + [{**forces[0], "t": 10.1}] + forces[1:], frames[:1] + [(10.1, frames[0][1])] + frames[1:]


if __name__ == "__main__":
    bw, sw = sys.argv[1:3]
    sets = {"booster": solved("booster", bw, "booster_forces.json"), "ship": ship(sw)}
    film = {}
    for name, (forces, items) in sets.items():
        x0, x1, z0, z1, top = BOX[name]
        tiles = [np.clip(np.nan_to_num(f)[::-1] / top * 255 + 0.5, 0, 255).astype(np.uint8) for _, f in items]      # nose up
        buf = io.BytesIO()
        Image.fromarray(np.hstack(tiles)).save(buf, "PNG", optimize=True)
        film[name] = {"box": [x0, x1, z0, z1], "top": top, "tiles": [t for t, _ in items], "states": forces, "png": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}
        print(name, len(forces), "force states,", len(items), "fields", tiles[0].shape, len(buf.getvalue()) // 1024, "kB", [t for t, _ in items])
    open(os.path.join(ROOT, "src", "09_cfd_data.js"), "w").write(
        "// Written by cad/linux/film_data.py. Do not edit.\n// Forces and mid-plane air speed at every solved flow state of the two catches (vehicle axes: +x away from the tower when upright, +z nose).\nconst CFD_FILM = " + json.dumps(film) + ";\n")
