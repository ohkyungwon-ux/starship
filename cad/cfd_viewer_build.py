# -*- coding: utf-8 -*-
"""Packs the exported CFD data into one page that opens by double click: cfd_viewer.html.

  python cad/cfd_viewer_build.py <folder written by cad/cfd_viewer_export.py> [output.html]

The page (cad/cfd_viewer_template.html) gets the surface and streamline block as base64, the flow grids gzipped and
as base64 (the browser unpacks them), and one JSON object with the array table,
the solved moments, the path of the animation (cad/out/trajectory.json) and the two colour scales.
three.js itself is loaded from a CDN when the page opens.
"""
import base64
import gzip
import json
import os
import sys

from matplotlib import colormaps

HERE = os.path.dirname(os.path.abspath(__file__))
data_dir = os.path.abspath(sys.argv[1])
out = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(HERE, "..", "cfd_viewer.html")

meta = json.load(open(os.path.join(data_dir, "manifest.json")))
blob = open(os.path.join(data_dir, "data.bin"), "rb").read()
assert len(blob) == meta["bytes"], (len(blob), meta["bytes"])
vol = open(os.path.join(data_dir, "vol.bin"), "rb").read()
assert len(vol) == meta["vol"]["bytes"], (len(vol), meta["vol"]["bytes"])

traj = json.load(open(os.path.join(HERE, "out", "trajectory.json")))
rows = traj["rows"]
meta["traj"] = {
    "fps": traj["fps"],
    "speed": [round(r["speed"], 3) for r in rows],
    "aoaDeg": [None if r["aoaDeg"] is None else round(r["aoaDeg"], 2) for r in rows],     # no angle without wind
    "alt": [round(r["alt"], 1) for r in rows],
    "noseDeg": [round(r["noseDeg"], 3) for r in rows],
    "wx": [round(r["windBody"][0], 3) for r in rows],
    "wz": [round(r["windBody"][2], 3) for r in rows],
    "phase": [r["phase"] for r in rows],
}
meta["lut"] = {name: [int(round(255 * c)) for i in range(256) for c in colormaps[name](i / 255.0)[:3]]
               for name in ("coolwarm", "viridis")}

page = open(os.path.join(HERE, "cfd_viewer_template.html"), encoding="utf-8").read()
for mark in ("/*__META__*/", "__DATA_B64__", "__VOL_B64__"):
    assert page.count(mark) == 1, mark
page = page.replace("/*__META__*/", json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
page = page.replace("__DATA_B64__", base64.b64encode(blob).decode("ascii"))
page = page.replace("__VOL_B64__", base64.b64encode(gzip.compress(vol, 9, mtime=0)).decode("ascii"))
with open(out, "w", encoding="utf-8", newline="\n") as f:
    f.write(page)
print("wrote", os.path.normpath(out), "%.2f MB" % (os.path.getsize(out) / 1e6))
