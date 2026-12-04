"""Export one office room-day from the SETU model for the Room console.
Usage: python scripts/export_room_day.py <path-to-setu_sim>
Writes data-src/room_day_office_delhi.json. Values come straight from the model; nothing is hand-written."""
import json, sys
from pathlib import Path
sim = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(sim))
import run_dashboard as rd

DATE, BAND = "2025-04-15", 2.5

def frame(f):
    r = lambda v, n=2: None if v is None else round(float(v), n)
    return {"t": f["time"], "out": r(f["t_out"], 1), "air": r(f["air"]), "felt": r(f["felt"]),
            "lo": r(f["lower"]), "hi": r(f["upper"]), "ppl": int(round(f["people"])), "co2": int(round(f["co2"])),
            "fan": int(f["fan"]), "target": r(f["target"], 1), "kw": r(f["room_kw"], 3), "ac": r(f["ac_kw"], 3),
            "mode": f["mode"], "flush": bool(f["night_flush"]), "price": r(f["price"]), "inBand": bool(f["in_band"]),
            "co2ok": bool(f["co2_ok"])}

r = rd.run_scenario({"building": "office", "city": "delhi", "date": DATE, "first": 0,
                     "through": rd.DAY_STEPS - 1, "zone": 0, "tuning": {"band": BAND}})
out = {"date": DATE, "city": "New Delhi", "room": "Open office 1, 125 m2", "band_half_width_c": BAND,
       "co2_limit": r["co2_limit"]}
for k in ("normal", "setu"):
    out[k] = {"metrics": {m: (round(v, 3) if v is not None else None) for m, v in r[k]["metrics"].items()},
              "frames": [frame(f) for f in r[k]["frames"]]}
Path(__file__).resolve().parent.parent.joinpath("data-src", "room_day_office_delhi.json").write_text(json.dumps(out))
print("ok", out["normal"]["metrics"], out["setu"]["metrics"])
