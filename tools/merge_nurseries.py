#!/usr/bin/env python3
"""Merge nurseries that were filed under two or more ids (one business, one id).

    python3 tools/merge_nurseries.py DATA_DIR [--dry-run]

Reads tools/nursery_aliases.json and, in every fruit file in DATA_DIR, renames each alias id to its canonical id:
the nursery object, every listing's nursery and listing id ("<nursery>--<variety>"), and last_run.checked.
It also renames keys in data/ship_timing.json and data/affiliates.json. Safe to run again: a second run changes nothing.
If a fruit file already has the canonical nursery, the alias's nursery object is dropped and its listings move over;
a listing whose new id already exists is reported and left alone rather than overwritten.
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))

def main(dd, dry):
    cfg = json.load(open(os.path.join(HERE, "nursery_aliases.json")))
    A, NAMES = cfg["aliases"], cfg.get("names", {})
    bad = [k for k, v in A.items() if v in A]
    if bad: sys.exit(f"alias chains not allowed (point straight at the canonical id): {bad}")
    total, problems, touched = 0, [], []
    for f in sorted(os.listdir(dd)):
        p = os.path.join(dd, f)
        if not f.endswith(".json"): continue
        d = json.load(open(p))
        if not (isinstance(d, dict) and d.get("fruit") and "listings" in d): continue
        ids = {n["id"]: n for n in d.get("nurseries", [])}
        changed = 0
        for old, new in A.items():
            if old not in ids: continue
            if new in ids:
                d["nurseries"] = [n for n in d["nurseries"] if n["id"] != old]
                problems.append(f"{f}: both {old} and {new} were here; kept {new}'s nursery details")
            else:
                ids[old]["id"] = new
            ids[new] = ids.pop(old) if new not in ids else ids[new]
            existing = {l["id"] for l in d["listings"]}
            for l in d["listings"]:
                if l["nursery"] != old: continue
                nid = f"{new}--{l['variety']}"
                if nid in existing: problems.append(f"{f}: {l['id']} not moved, {nid} already exists"); continue
                existing.discard(l["id"]); l["id"], l["nursery"] = nid, new; existing.add(nid); changed += 1
            lr = d.get("last_run") or {}
            if isinstance(lr.get("checked"), list): lr["checked"] = sorted({A.get(x, x) for x in lr["checked"]})
            changed += 1
        for n in d.get("nurseries", []):
            if n["id"] in NAMES and n.get("name") != NAMES[n["id"]] and any(v == n["id"] for v in A.values()):
                n["name"] = NAMES[n["id"]]; changed += 1
        if changed:
            touched.append(f); total += changed
            if not dry: json.dump(d, open(p, "w"), indent=1, ensure_ascii=False)
    for side in ("ship_timing.json", "affiliates.json"):
        p = os.path.join(dd, side)
        if not os.path.exists(p): continue
        d = json.load(open(p)); m = d.get("nurseries")
        if not isinstance(m, dict): continue
        moved = 0
        for old, new in A.items():
            if old in m:
                if new not in m: m[new] = m[old]
                del m[old]; moved += 1
        if moved:
            touched.append(side)
            if not dry: json.dump(d, open(p, "w"), indent=1, ensure_ascii=False)
    print(("DRY RUN: would change " if dry else "changed ") + (", ".join(touched) or "nothing"))
    for x in problems: print("NOTE", x)

if __name__ == "__main__":
    if len(sys.argv) < 2: sys.exit(__doc__)
    main(sys.argv[1], "--dry-run" in sys.argv)
