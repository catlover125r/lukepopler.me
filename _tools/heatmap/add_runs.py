#!/usr/bin/env python3
"""Add new runs to an existing running/tracks.json without the original export.

Usage:
  add_runs.py <file.fit|.gpx|.tcx or folder> [...] [--out running/tracks.json]

Each new file goes through the same trim / split / simplify / quantize steps as
build_heatmap.py, so a run that is already in tracks.json comes out identical
and is skipped. Overlapping batches are safe. The color lookup tables are
recomputed over all runs.
"""
import json
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_heatmap import (CORE, JUMP_M, LUT_ZOOMS, Q, SIMPLIFY_M, hav, is_run,  # noqa: E402
                           lut_for, merc, parse_file, raster_counts, rdp, split_jumps, trim_ends)


def decode(tracks):
    out = []
    for t in tracks:
        segs = []
        for d in t:
            a = np.array(d, np.int64).reshape(-1, 2)
            segs.append(np.cumsum(a, axis=0))
        out.append(segs)
    return out


def key(segs):
    return b"|".join(q.tobytes() for q in segs)


def process(pts):
    segs = []
    for part in split_jumps(trim_ends(pts)):
        xy = np.array([merc(la, lo) for la, lo in part])
        mpu = 40075016.7 * math.cos(math.radians(part[0][0]))
        s = rdp(xy * mpu, SIMPLIFY_M) / mpu
        q = np.round(s * Q).astype(np.int64)
        q = q[np.r_[True, np.any(np.diff(q, axis=0) != 0, axis=1)]]
        if len(q) > 1:
            segs.append(q)
    return segs


def main():
    args = sys.argv[1:]
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "running", "tracks.json")
    if "--out" in args:
        i = args.index("--out")
        out = args[i + 1]
        del args[i:i + 2]
    files = []
    for a in args:
        if os.path.isdir(a):
            files += [os.path.join(a, f) for f in sorted(os.listdir(a))]
        else:
            files.append(a)

    with open(out) as f:
        doc = json.load(f)
    tracks = decode(doc["tracks"])
    known = {key(s) for s in tracks}
    added = dup = skipped = 0
    km = 0.0
    for path in files:
        with open(path, "rb") as f:
            pts, sport = parse_file(path, f.read())
        if not pts or not is_run(None, sport) or sport == "indoor":
            skipped += 1
            continue
        segs = process(pts)
        if not segs:
            skipped += 1
            continue
        k = key(segs)
        if k in known:
            dup += 1
            print("already there:", os.path.basename(path), file=sys.stderr)
            continue
        for a, b in zip(pts, pts[1:]):
            d = hav(a, b)
            if d < JUMP_M:
                km += d / 1000
        tracks.append(segs)
        known.add(k)
        added += 1

    indexed = list(enumerate(tracks))
    cx0, cy0 = merc(CORE["north"], CORE["west"])
    cx1, cy1 = merc(CORE["south"], CORE["east"])
    core_q = (cx0 * Q, cy0 * Q, cx1 * Q, cy1 * Q)
    doc["luts"] = {str(z): lut_for(raster_counts(indexed, z, core_q)) for z in LUT_ZOOMS}
    doc["tracks"] = [[np.vstack([q[:1], np.diff(q, axis=0)]).ravel().tolist() for q in segs]
                     for segs in tracks]
    doc["runs"] = len(tracks)
    doc["miles"] = doc["miles"] + round(km / 1.609344)
    with open(out, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    print(f"added {added}, {dup} already there, {skipped} skipped -> "
          f"{doc['runs']} runs, {doc['miles']} mi ({os.path.getsize(out) / 1e6:.2f} MB)", file=sys.stderr)


if __name__ == "__main__":
    main()
