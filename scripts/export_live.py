"""Export the reference office (New Delhi, 40 rooms) for the SETU Live demo.

Usage: python scripts/export_live.py <path-to-setu_sim>
Writes data-src/live_office_delhi.json. Every value comes from the SETU model; nothing is hand-written.

Contents
- two days at 15-minute steps (a spring day and the hottest grid-event day), each with every room's
  air temperature, people, CO2, fan speed and AC power for normal running and for SETU,
  plus building totals for normal running, SETU, and SETU with a DISCOM event
- monthly energy and bill for normal running and SETU
- the year's work orders from the fault finder
"""
import json
import sys
from pathlib import Path

import numpy as np

sim = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(sim))
from setu.simulator import BASELINE, SETU, load_config, simulate  # noqa: E402

A, ARCH = load_config()
STEPS_PER_DAY = 96
c = A["comfort"]


def day_slice(doy):
    return slice((doy - 1) * STEPS_PER_DAY, doy * STEPS_PER_DAY)


def rooms(arch):
    names, counts = [], {}
    for g in arch["office"]["zones"]:
        for _ in range(g["n"]):
            counts[g["type"]] = counts.get(g["type"], 0) + 1
            label = {"open_office": "Open office", "meeting_room": "Meeting room", "cabin": "Cabin"}[g["type"]]
            names.append({"name": f"{label} {counts[g['type']]}", "type": g["type"], "area": g["area_m2"]})
    return names


def zone_day(run, sl):
    z = run["zone"]
    r1 = lambda x: np.round(np.asarray(x[sl], dtype=float), 1).T.tolist()
    return {
        "air": r1(z["top"]),
        "ppl": np.asarray(z["occ"][sl]).round().astype(int).T.tolist(),
        "co2": np.asarray(z["co2"][sl]).round().astype(int).T.tolist(),
        "fan": np.asarray(z["fan"][sl]).astype(int).T.tolist(),
        "acKw": np.round(np.asarray(z["p_ac"][sl], dtype=float) / 1000, 2).T.tolist(),
        "inBand": np.asarray(z["in_band"][sl]).astype(int).T.tolist(),
    }


def main():
    base = simulate("office", "delhi", BASELINE, A, ARCH, keep_zone_series=True)
    setu = simulate("office", "delhi", SETU, A, ARCH, keep_zone_series=True)
    event = simulate("office", "delhi", SETU, A, ARCH, dr=True)
    wx = setu["wx"]
    hot = int(event["dr_days"][0]) if event["dr_days"] else 143
    days = {"spring": 105, "event": hot}
    out = {"building": "Reference office, New Delhi, 5,000 m2, 40 rooms", "rooms": rooms(ARCH),
           "imacHalfWidth": c["band_half_width_c"], "co2Limit": c["co2_limit_ppm"],
           "drWindow": list(event["dr_window"]), "days": {}}
    for key, doy in days.items():
        sl = day_slice(doy)
        tn = c["imac_slope"] * wx["t_rm30"].values[sl] + c["imac_intercept"]
        stamp = wx.index[sl][0]
        out["days"][key] = {
            "doy": doy, "date": f"{stamp:%Y-%m-%d}", "label": f"{stamp:%A %d %B}",
            "outdoor": np.round(wx["t_out"].values[sl], 1).tolist(),
            "neutral": np.round(tn, 2).tolist(),
            "price": np.round(setu["ts"]["price"].values[sl], 2).tolist(),
            "kw": {"normal": np.round(base["ts"]["kw_total"].values[sl], 1).tolist(),
                   "setu": np.round(setu["ts"]["kw_total"].values[sl], 1).tolist(),
                   "event": np.round(event["ts"]["kw_total"].values[sl], 1).tolist()},
            "normal": zone_day(base, sl), "setu": zone_day(setu, sl),
        }
    dt_h = A["time"]["step_minutes"] / 60
    months = []
    for (m, gb), (_, gs) in zip(base["ts"].groupby(base["ts"].index.month), setu["ts"].groupby(setu["ts"].index.month)):
        months.append({"month": int(m),
                       "kwhNormal": round(float(gb["kw_total"].sum() * dt_h)), "kwhSetu": round(float(gs["kw_total"].sum() * dt_h)),
                       "rsNormal": round(float((gb["kw_total"] * gb["price"]).sum() * dt_h)),
                       "rsSetu": round(float((gs["kw_total"] * gs["price"]).sum() * dt_h))})
    out["months"] = months
    out["kpi"] = {k: (float(v) if isinstance(v, (int, float, np.floating, np.integer)) else v)
                  for k, v in setu["kpi"].items() if isinstance(v, (int, float, np.floating, np.integer))}
    out["kpiNormal"] = {k: float(v) for k, v in base["kpi"].items() if isinstance(v, (int, float, np.floating, np.integer))}
    names = out["rooms"]
    out["workOrders"] = [dict(w, room=names[w["zone"]]["name"]) for w in setu["work_orders"]]
    dest = Path(__file__).resolve().parent.parent / "data-src" / "live_office_delhi.json"
    dest.write_text(json.dumps(out, separators=(",", ":"), default=float))
    print("wrote", dest, round(dest.stat().st_size / 1024), "KB; event day", out["days"]["event"]["date"])


if __name__ == "__main__":
    main()
