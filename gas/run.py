# Runs the gas dynamics of the film: the Euler solution of the jets, then the lattice Boltzmann flow of the smoke fed by it.
#
#   python3 gas/run.py <work folder> euler [case ...]
#   python3 gas/run.py <work folder> smoke [launch booster ship]
#   python3 gas/run.py <work folder> pack            -> src/11_gas_data.js, data/gas_jets.csv, data/gas_smoke_<chapter>.csv
#
# Needs gcc, node and numpy. Everything the solvers assume is listed in ENGINE and below; none of it is flight data.
import base64, gzip, io, json, math, os, subprocess, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
# One engine at full thrust (2.45 MN, from the published total of 33). Chamber pressure, gas temperature, area ratio and the gas's
# properties are assumed; the exit state follows from isentropic flow and gives back the thrust within a few per cent.
ENGINE = {"pc": 350e5, "Tc": 3600.0, "gamma": 1.2, "R": 370.0, "area_ratio": 34.0, "r": 0.65, "fuel": 0.13, "q_fuel": 17e6}
RHO, T0, P0 = 1.2, 293.0, 101325.0


def exit_state(throttle):
    g, A = ENGINE["gamma"], ENGINE["area_ratio"]
    f = lambda M: (2 / (g + 1) * (1 + (g - 1) / 2 * M * M)) ** ((g + 1) / (2 * (g - 1))) / M - A
    lo, hi = 1.5, 8.0
    for _ in range(80): m = (lo + hi) / 2; lo, hi = (m, hi) if f(m) < 0 else (lo, m)
    k = 1 + (g - 1) / 2 * lo * lo
    p, T = throttle * ENGINE["pc"] * k ** (-g / (g - 1)), ENGINE["Tc"] / k
    u = lo * math.sqrt(g * ENGINE["R"] * T); area = math.pi * ENGINE["r"] ** 2
    flow = p / (ENGINE["R"] * T) * u * area
    return {"M": lo, "p": p, "T": T, "u": u, "flow": flow, "thrust": flow * u + (p - P0) * area}


one = lambda n: n * math.pi * 0.65 ** 2                                          # exit area of n engines
ring = lambda n, r: (r - one(n) / (4 * math.pi * r), r + one(n) / (4 * math.pi * r))
CENTRE, MID, OUTER = (0, math.sqrt(3) * 0.65), ring(10, 2.45), ring(20, 4.0)    # engines side by side, spread into rings of the same area
JETS = {  # throttle, slots of gas, engines, ambient (Pa, K), dx, nr, nz, averaging from, to (s)
    "low": (0.42, [(0, 0.65)], 1, (P0, T0), 0.065, 92, 770, 0.10, 0.16),
    "half": (0.62, [(0, 0.65)], 1, (P0, T0), 0.065, 92, 770, 0.09, 0.15),
    "high": (0.90, [(0, 0.65)], 1, (P0, T0), 0.065, 92, 770, 0.08, 0.14),
    "thirteen": (0.88, [CENTRE, MID], 13, (P0, T0), 0.11, 130, 820, 0.12, 0.20),
    "all": (1.0, [CENTRE, MID, OUTER], 33, (P0, T0), 0.14, 150, 860, 0.15, 0.25),
    "space_one": (1.0, [(0, 0.65)], 1, (8.0, 220.0), 0.13, 280, 620, 0.055, 0.075),
    "space_three": (0.6, [CENTRE], 3, (8.0, 220.0), 0.2, 260, 600, 0.08, 0.105),
}
BOX = {"launch": (160, 104, 160, -340, -320), "booster": (96, 130, 90, 0, 0), "ship": (120, 130, 90, 0, 0)}


def build(work, name):
    exe = os.path.join(work, name)
    subprocess.check_call(["gcc", "-O3", "-march=native", "-ffast-math", "-fopenmp", os.path.join(HERE, name + ".c"), "-o", exe, "-lm"]); return exe


def euler(work, names):
    exe = build(work, "euler_jet")
    for n in names or JETS:
        th, slots, _, (pa, ta), dx, nr, nz, a, b = JETS[n]; e = exit_state(th)
        print(n, {k: round(v, 3) for k, v in e.items()}, flush=True)
        subprocess.check_call([exe, os.path.join(work, n + ".bin")] + [repr(x) for x in (dx, nr, nz, a, b, pa, ta, e["p"], e["T"], e["u"], len(slots))] + [repr(float(x)) for s in slots for x in s])


def handoff(work, name):
    """What the Euler solution carries down through the middle third of its box, per second: thrust (N), exhaust (kg), heat (J, the
    kinetic energy and what is still to burn included) and the radius that holds nine tenths of the thrust (m)."""
    dx, f = field(os.path.join(work, name + ".bin")); rho, u, v, T, p, Z, w, _ = f.astype(float); nz, nr = rho.shape; pa = JETS[name][3][0]
    ring_area = 2 * np.pi * (np.arange(nr) + 0.5) * dx * dx; mid = slice(nz // 3, 2 * nz // 3); up = np.maximum(u, 0)
    push = (rho * up * u + p - pa) * ring_area; flow = (rho * up * Z * ring_area).sum(1)
    R = Z * ENGINE["R"] + (1 - Z) * 287.0; cp = R * np.where(Z > 0.5, 1.2 / 0.2, 1.4 / 0.4)
    burnt = np.cumsum((w * ring_area).sum(1)) * dx; fuel = flow[1:4].mean() * ENGINE["fuel"] * ENGINE["q_fuel"]
    heat = (rho * up * (cp * (T - T0) + u * u / 2) * ring_area).sum(1) + np.maximum(0, fuel - burnt)
    held = np.cumsum(np.maximum(push[mid].mean(0), 0)); r = (np.searchsorted(held, 0.9 * held[-1]) + 1) * dx
    return {"thrust": push[mid].sum(1).mean(), "flow": flow[mid].mean(), "heat": heat[mid].mean(), "r": r, "burnt": burnt[2 * nz // 3] / fuel}


def smoke(work, names):
    exe = build(work, "lbm_smoke")
    jet = {}                                                                      # per newton of the engines' rated thrust, for 1, 13 and 33 engines lit
    for n in ("low", "high", "thirteen", "all"):
        h, N = handoff(work, n), JETS[n][0] * JETS[n][2] * 2.45e6; jet[n] = {"push": h["thrust"] / N, "flow": h["flow"] / N, "heat": h["heat"] / N, "r": h["r"]}
        print("euler ->", n, {k: float("%.4g" % x) for k, x in h.items()}, "thrust kept %.3f" % jet[n]["push"], flush=True)
    src = json.loads(subprocess.check_output(["node", os.path.join(HERE, "sources.js")]))
    for n in names or BOX:
        nx, ny, nz, ox, oz = BOX[n]; dx, m = 4.0, src["mount"]; tz = 0
        mx = m["x"] + (src["towerB"]["x"] if n == "booster" else 0); tz = src["towerB"]["z"] if n == "booster" else m["z"]
        x0, z0 = {"launch": (mx + ox, tz + oz), "booster": (mx - 150, tz - 180), "ship": (mx - 300, tz - 180)}[n]
        rows = []
        for t, ex, ey, ez, a, b, c, F, lit, th, start in src[n]["rows"]:
            j = jet["all" if lit > 13 else "thirteen" if lit > 5 else "high" if th > 0.66 else "low"]; r = math.hypot(j["r"], 1.0 if 1 < lit <= 5 else 0)
            # at launch the pad's water takes up three tenths of the heat (assumed)
            rows.append([t, ex, ey, ez, a, b, c, F * j["push"], F * j["heat"] * (0.7 if n == "launch" else 1), F * j["flow"], r, start])
        mist = 7000 if n == "launch" else 0                                                    # kg/s of water thrown up as droplets by the pad's deluge: assumed
        head = [nx, ny, nz, dx, x0, z0, 110, src["wind"]["x"], src["wind"]["z"], src[n]["end"], 0.25, 1500 if n == "launch" else 800, 16, mist, mx, 6 if n == "launch" else 2, tz, 15, len(rows)]
        case = os.path.join(work, n + ".txt")
        open(case, "w").write(" ".join(map(str, head)) + "\n" + "\n".join(" ".join("%.6g" % x for x in r) for r in rows))
        with open(os.path.join(work, n + ".csv"), "w") as log: subprocess.check_call([exe, case, os.path.join(work, n + ".trc"), "1" if n == "launch" else "1.7"], stdout=log)      # a jet in free air drags its own wind along and needs the wider column


TILE = (64, 256)                                                                  # across the jet, along it


def field(path):
    b = open(path, "rb").read(); nr, nz = np.frombuffer(b, np.int32, 2); dx = float(np.frombuffer(b, np.float32, 1, 8)[0])
    return dx, np.frombuffer(b, np.float32, offset=12).reshape(8, nz, nr)


def shrink(a, w, h):                                                              # area means on a coarser grid
    for axis, n in ((1, w), (0, h)):
        m = a.shape[axis]; c = np.concatenate([np.zeros_like(a.take([0], axis)), np.cumsum(a, axis, dtype=float)], axis); at = np.linspace(0, m, n + 1); i = np.minimum(at.astype(int), m - 1)
        f = (at - i).reshape((-1, 1) if axis == 0 else (1, -1)); v = c.take(i, axis) + (c.take(i + 1, axis) - c.take(i, axis)) * f; a = np.diff(v, axis=axis) * n / m
    return a


def steady(a, u, dz):
    """The means still hold a few of the vortex rings that happened to pass. Outside the fast core the field is therefore also averaged
    along the stream, over a stretch that grows with the distance from the nozzle; the core, with its shock cells, is left as it is."""
    nz = len(a); fast = np.clip((u / 3200 - 0.25) / 0.3, 0, 1); s = np.vstack([np.zeros((1, a.shape[1])), np.cumsum(a, 0, dtype=float)]); out = np.empty_like(a, dtype=float)
    for j in range(nz):
        h = max(2, int((3 + 0.45 * j * dz) / dz)); lo, hi = max(0, j - h), min(nz, j + h + 1); out[j] = (s[hi] - s[lo]) / (hi - lo)
    return (a * fast + out * (1 - fast)) * np.clip((u - 80) / 400, 0, 1)                 # and what hangs about beside the jet since the start is dropped


def pack(work):
    from PIL import Image
    names = [n for n in JETS if os.path.exists(os.path.join(work, n + ".bin"))]; raw = {n: field(os.path.join(work, n + ".bin")) for n in names}
    ground = [n for n in names if not n.startswith("space")]
    peak = {k: [max(np.percentile(raw[n][1][i][raw[n][1][i] > 0], 99.7) if (raw[n][1][i] > 0).any() else 1e-9 for n in g) for i in (7, 6)] for k, g in (("air", ground), ("space", [n for n in names if n not in ground])) if g}
    tiles, meta, rows = [], {}, ["case,engines,throttle,ambient_Pa,z_m,axis_speed_mps,axis_temperature_K,axis_pressure_Pa,axis_exhaust_share,heat_release_W_per_m,exhaust_flow_kgps,momentum_N"]
    for k, n in enumerate(names):
        dx, f = raw[n]; th, slots, eng, (pa, ta), *_ = JETS[n]; nz, nr = f.shape[1:]; p = peak["air" if n in ground else "space"]
        if n in ground: f = f.copy(); f[7], f[6], f[5] = (steady(f[i], f[1], dx) for i in (7, 6, 5)); f[3] = steady(f[3], f[1], dx)
        ch = [np.sqrt(np.clip(shrink(f[i], *TILE) / q, 0, 1)) for i, q in ((7, p[0]), (6, p[1]))] + [np.clip(shrink(f[3] * np.clip(f[5] * 4, 0, 1), *TILE) / 3500, 0, 1)]
        if n not in ground:                                                       # nothing burns up there: what is seen is sunlight on the gas, so its density is stored
            ch = [np.clip(shrink(f[0] * f[5], *TILE) / f[0][0].max(), 0, 1) ** 0.33] + [np.zeros(TILE[::-1])] * 2
        tiles.append((np.dstack(ch) * 255 + 0.5).astype(np.uint8))
        meta[n] = {"tile": k, "throttle": 1 if n == "all" or n.startswith("space") else th, "engines": eng, "r": round(nr * dx, 3), "z": round(nz * dx, 3), "space": int(n.startswith("space"))}
        ring_area = 2 * np.pi * (np.arange(nr) + 0.5) * dx * dx
        for j in range(0, nz, max(1, round(1 / dx))):
            rho, u, v, T, pr, Z, w, g = raw[n][1][:, j]
            rows.append("%s,%d,%.2f,%.0f,%.2f,%.1f,%.1f,%.0f,%.4f,%.4g,%.1f,%.5g" % (n, eng, th, pa, (j + 0.5) * dx, u[0], T[0], pr[0], Z[0], (w * ring_area).sum(), (rho * u * Z * ring_area).sum(), ((rho * u * u + pr - pa) * ring_area).sum()))
    buf = io.BytesIO(); Image.fromarray(np.hstack(tiles)).save(buf, "PNG", optimize=True)
    data = os.path.join(ROOT, "data"); os.makedirs(data, exist_ok=True)
    open(os.path.join(data, "gas_jets.csv"), "w").write("\n".join(rows) + "\n")
    smokes, sheets = {}, {"jets": "\n".join(rows) + "\n"}
    for n in BOX:
        path = os.path.join(work, n + ".trc")
        if not os.path.exists(path): continue
        b = open(path, "rb").read(); N, K = np.frombuffer(b, np.int32, 2); h = np.frombuffer(b, np.float32, 3 * N, 8).reshape(N, 3); r = np.frombuffer(b, np.float32, offset=8 + 12 * N).reshape(K, N, 5).transpose(1, 0, 2)
        keep = np.where((h[:, 0] < 1e6) & (h[:, 2] > 0))[0]; keep = keep[np.argsort(h[keep, 0])]; h, r = h[keep], r[keep].copy(); N = len(keep)
        for i in range(N):                                                        # before its birth a tracer waits where it will appear
            j = int(np.ceil(h[i, 0] / 0.25)); j = min(j, K - 1); r[i, :j] = r[i, j]; r[i, :j, 4] = 0
        q = np.round(r[:, :, :3] / 0.1).astype(int); q = np.clip(q, -32767, 32767); d = np.diff(q, axis=1, prepend=np.zeros((N, 1, 3), int)).transpose(2, 0, 1).astype(np.int16)
        d8 = np.ascontiguousarray(d).view(np.uint8).reshape(3, N, K, 2)
        s, m = np.clip(np.round(r[:, :, 3] / 0.6), 0, 255).astype(np.uint8), np.clip(np.round(r[:, :, 4] / h[:, 2:3] * 255), 0, 255).astype(np.uint8)
        z = gzip.compress(d8[..., 0].tobytes() + d8[..., 1].tobytes() + s.tobytes() + m.tobytes(), 9, mtime=0)
        smokes[n] = {"n": N, "samples": int(K), "every": 0.25, "step": 0.1, "birth": [round(float(x), 2) for x in h[:, 0]], "kind": "".join(str(int(x)) for x in h[:, 1]), "kg": [float("%.3g" % x) for x in h[:, 2]], "gz": base64.b64encode(z).decode()}
        sheets["smoke_" + n] = open(os.path.join(work, n + ".csv")).read(); open(os.path.join(data, "gas_smoke_%s.csv" % n), "w").write(sheets["smoke_" + n])
        print(n, N, "tracers", K, "samples", len(z) // 1024, "kB")
    film = {"jets": {"names": names, "fields": meta, "png": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}, "smoke": smokes, "csv": sheets}
    open(os.path.join(ROOT, "src", "11_gas_data.js"), "w").write("// Written by gas/run.py pack. Do not edit.\n// The Euler solution of the jets (glow, heat release, temperature over radius and distance) and the lattice flow's smoke tracers.\nconst GAS_FILM = " + json.dumps(film, separators=(",", ":")) + ";\n")
    print(names, "jets", len(buf.getvalue()) // 1024, "kB")


if __name__ == "__main__":
    work = os.path.abspath(sys.argv[1]); os.makedirs(work, exist_ok=True)
    {"euler": euler, "smoke": smoke, "pack": lambda w, n: pack(w)}[sys.argv[2]](work, sys.argv[3:])
