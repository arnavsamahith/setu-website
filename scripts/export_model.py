"""Export every model file the website uses that is not already a CSV in the simulation's outputs/runs folder.

Usage: python scripts/export_model.py <path-to-simulation-folder>     (about 3 minutes on 8 cores)
Writes to data-src/: live_office_delhi.json, daily_savings_office.json, room_day_office_delhi.json, floor_office_delhi.json,
and copies outputs/runs/* and outputs/numbers.json. Every value comes from the final SETU model; nothing is hand-written.
"""
import json
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

sim = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(sim))
from setu.equipment import CFG as EQ  # noqa: E402
from setu.simulator import BASELINE, EQUIPMENT, final_solution, load_config, simulate  # noqa: E402

DEST = Path(__file__).resolve().parent.parent / "data-src"
A0, ARCH = load_config()
A = final_solution(A0, "office")
DT = A["time"]["step_minutes"] / 60
DAY = 96
DATE, BAND, STEP_1500 = "2025-04-15", 2.5, 59      # one room's day and the 15:00 floor map (step 59 ends at 15:00)
SPRING, EVENT = 105, 143                            # days of year shown in the live demo; EVENT is checked below
CITIES = ("delhi", "mumbai", "ahmedabad", "bengaluru")


def room_names():
    names, counts = [], {}
    for g in ARCH["office"]["zones"]:
        for _ in range(g["n"]):
            counts[g["type"]] = counts.get(g["type"], 0) + 1
            label = {"open_office": "Open office", "meeting_room": "Meeting room", "cabin": "Cabin"}[g["type"]]
            names.append({"name": f"{label} {counts[g['type']]}", "type": g["type"], "area": g["area_m2"]})
    return names


def zone_day(run, sl):
    z = run["zone"]
    r = lambda x, d=1: np.round(np.asarray(x[sl], dtype=float), d).T.tolist()
    i = lambda x: np.asarray(x[sl], dtype=float).round().astype(int).T.tolist()
    return {"air": r(z["top"]), "ppl": i(z["occ"]), "co2": i(z["co2"]), "acKw": r(z["p_ac"] / 1000, 2), "inBand": i(z["in_band"])}


def year(job):
    """One yearly run, reduced to what the site needs."""
    city, policy, dr = job
    r = simulate("office", city, BASELINE if policy == "normal" else EQUIPMENT, A, ARCH, dr=dr, keep_zone_series=city == "delhi" and not dr)
    ts = r["ts"]
    out = {"ts": ts[["kw_total", "price", "doy", "dow", "hour", "t_out"]], "orders": r["work_orders"], "dr_days": r["dr_days"], "win": r["dr_window"],
           "kpi": {k: float(v) for k, v in r["kpi"].items() if isinstance(v, (int, float, np.floating, np.integer))}}
    if city == "delhi" and not dr:
        out["days"] = {k: zone_day(r, slice((d - 1) * DAY, d * DAY)) for k, d in (("spring", SPRING), ("event", EVENT))}
        c = A["comfort"]
        out["neutral"] = {k: np.round(c["imac_slope"] * r["wx"]["t_rm30"].values[(d - 1) * DAY:d * DAY] + c["imac_intercept"], 2).tolist()
                          for k, d in (("spring", SPRING), ("event", EVENT))}
        z, gid = r["zone"], r["plant"].gid
        empty = z["occ"] <= 0
        out["units"] = [{"kwh": float(z["p_ac"][:, gid == g].sum() * DT / 1000), "kwhEmpty": float((z["p_ac"] * empty)[:, gid == g].sum() * DT / 1000)}
                        for g in range(r["plant"].G)]
    return job, out


def room_day(z_step):
    import run_dashboard as rd
    z, step = z_step
    return z, step, rd.run_scenario({"building": "office", "city": "delhi", "date": DATE, "first": 0, "through": step, "zone": z, "tuning": {"band": BAND}})


def main():
    jobs = [("delhi", "setu", True)] + [(c, p, False) for c in CITIES for p in ("normal", "setu")]
    with ProcessPoolExecutor(8) as ex:
        fut_rooms = ex.map(room_day, [(0, DAY - 1)] + [(z, STEP_1500) for z in range(40)])
        R = dict(ex.map(year, jobs))
        rooms_out = list(fut_rooms)
    n, s, e = R[("delhi", "normal", False)], R[("delhi", "setu", False)], R[("delhi", "setu", True)]
    assert e["dr_days"][0] and EVENT in e["dr_days"], e["dr_days"]
    names, units = room_names(), EQ["office"]

    # ---- the live demo
    out = {"building": "Reference office, New Delhi, 5,000 m2, 40 rooms", "rooms": names,
           "machines": [{"name": u["name"], "kind": u["kind"], "rooms": u["rooms"], "yearNormal": {k: round(v) for k, v in n["units"][g].items()},
                         "yearSetu": {k: round(v) for k, v in s["units"][g].items()}} for g, u in enumerate(units)],
           "imacHalfWidth": A["comfort"]["band_half_width_c"], "co2Limit": A["comfort"]["co2_limit_ppm"], "drWindow": list(e["win"]), "days": {}}
    for key, doy in (("spring", SPRING), ("event", EVENT)):
        sl = slice((doy - 1) * DAY, doy * DAY)
        stamp = n["ts"].index[sl][0]
        out["days"][key] = {"doy": doy, "date": f"{stamp:%Y-%m-%d}", "label": f"{stamp:%A %d %B}", "outdoor": n["ts"]["t_out"].values[sl].round(1).tolist(),
                            "neutral": n["neutral"][key], "price": n["ts"]["price"].values[sl].round(2).tolist(),
                            "kw": {k: r["ts"]["kw_total"].values[sl].round(1).tolist() for k, r in (("normal", n), ("setu", s), ("event", e))},
                            "normal": n["days"][key], "setu": s["days"][key]}
    months = []
    for m in range(1, 13):
        a, b = (r["ts"][r["ts"].index.month == m] for r in (n, s))
        k = lambda t: round(float(t["kw_total"].sum() * DT)); rs = lambda t: round(float((t["kw_total"] * t["price"]).sum() * DT))
        months.append({"month": m, "kwhNormal": k(a), "kwhSetu": k(b), "rsNormal": rs(a), "rsSetu": rs(b)})
    out.update(months=months, kpi=s["kpi"], kpiNormal=n["kpi"])
    (DEST / "live_office_delhi.json").write_text(json.dumps(out, separators=(",", ":")))

    # ---- savings by the day's highest temperature, four cities, working days
    rows = []
    for c in CITIES:
        b, t = R[(c, "normal", False)]["ts"], R[(c, "setu", False)]["ts"]
        d = pd.DataFrame({"doy": b.doy, "dow": b.dow, "t": b.t_out, "kb": b.kw_total * DT, "ks": t.kw_total * DT,
                          "rb": b.kw_total * DT * b.price, "rs": t.kw_total * DT * t.price})
        rows.append(d.groupby("doy").agg(dow=("dow", "first"), tmax=("t", "max"), kb=("kb", "sum"), ks=("ks", "sum"), rb=("rb", "sum"), rs=("rs", "sum")))
    D = pd.concat(rows); D = D[D.dow < 5]
    old = json.loads((DEST / "daily_savings_office.json").read_text())
    lo0, hi0 = old["bands"][0][0], old["bands"][-1][0]
    bands = []
    for lo in range(lo0, hi0 + 1, 2):
        m = D[((D.tmax >= lo) | (lo == lo0)) & ((D.tmax < lo + 2) | (lo == hi0))]
        bands.append([lo, lo + 2, round(m.kb.median()), round((m.kb - m.ks).median()), round((m.rb - m.rs).median())])
    old["bands"] = bands
    (DEST / "daily_savings_office.json").write_text(json.dumps(old, separators=(",", ":")))

    # ---- one room's day, and all 40 rooms at 15:00
    def frame(f):
        r = lambda v, d=2: None if v is None else round(float(v), d)
        return {"t": f["time"], "out": r(f["t_out"], 1), "air": r(f["air"]), "felt": r(f["felt"]), "lo": r(f["lower"]), "hi": r(f["upper"]),
                "ppl": int(round(f["people"])), "co2": int(round(f["co2"])), "ach": r(f["ach"], 1), "target": r(f["target"], 1), "kw": r(f["room_kw"], 3),
                "ac": r(f["ac_kw"], 3), "light": r(f["light_kw"], 3), "vent": r(f["vent_kw"], 3), "mode": f["mode"], "flush": bool(f["night_flush"]), "price": r(f["price"]), "inBand": bool(f["in_band"]), "co2ok": bool(f["co2_ok"])}
    full = rooms_out[0][2]
    rd_out = {"date": DATE, "city": "New Delhi", "room": "Open office 1, 125 m2", "band_half_width_c": BAND, "co2_limit": full["co2_limit"]}
    for k in ("normal", "setu"):
        rd_out[k] = {"metrics": {m: (round(v, 3) if v is not None else None) for m, v in full[k]["metrics"].items()}, "frames": [frame(f) for f in full[k]["frames"]]}
    (DEST / "room_day_office_delhi.json").write_text(json.dumps(rd_out))
    zones = []
    for z, _, r in rooms_out[1:]:
        f = r["setu"]["frames"][-1]
        zones.append({"zone": z, "type": names[z]["type"], "air": round(f["air"], 1), "lo": round(f["lower"], 1), "hi": round(f["upper"], 1),
                      "ppl": int(round(f["people"])), "co2": int(f["co2"]), "inBand": bool(f["in_band"]), "co2ok": bool(f["co2_ok"]),
                      "kwhSetu": round(r["setu"]["metrics"]["kwh"], 2), "kwhBase": round(r["normal"]["metrics"]["kwh"], 2)})
    (DEST / "floor_office_delhi.json").write_text(json.dumps({"date": DATE, "time": "15:00", "zones": zones}))

    # ---- everything run_all.py and make_numbers.py already wrote
    for f in list((sim / "outputs" / "runs").glob("*.csv")) + [sim / "outputs" / "runs" / "summary.json", sim / "outputs" / "numbers.json"]:
        if f.exists():
            shutil.copy(f, DEST / f.name)
    print("year kWh", round(n["kpi"]["kWh"]), "to", round(s["kpi"]["kWh"]))
    print("room day", rd_out["normal"]["metrics"], rd_out["setu"]["metrics"])
    print("15:00:", sum(z["inBand"] for z in zones if z["ppl"]), "of", sum(z["ppl"] > 0 for z in zones), "occupied rooms in band,", sum(z["co2ok"] for z in zones), "with CO2 ok,",
          round(sum(z["kwhSetu"] for z in zones)), "vs", round(sum(z["kwhBase"] for z in zones)), "kWh")
    print("daily bands", bands)


if __name__ == "__main__":
    main()
