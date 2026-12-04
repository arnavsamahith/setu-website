"""Export every zone of the reference office at one moment, for the facility manager's comfort map.
Usage: python scripts/export_floor.py <path-to-setu_sim>  -> data-src/floor_office_delhi.json"""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
import run_dashboard as rd
DATE, BAND, STEP = "2025-04-15", 2.5, 59   # step 59 ends at 15:00
zones = [g for g in rd.ARCHETYPES["office"]["zones"] for _ in range(g["n"])]
rows = []
for i, z in enumerate(zones):
    r = rd.run_scenario({"building": "office", "city": "delhi", "date": DATE, "first": 0, "through": STEP,
                         "zone": i, "tuning": {"band": BAND}})
    f = r["setu"]["frames"][-1]
    day_kwh = r["setu"]["metrics"]["kwh"]; base_kwh = r["normal"]["metrics"]["kwh"]
    rows.append({"zone": i, "type": z["type"], "air": round(f["air"], 1), "lo": round(f["lower"], 1), "hi": round(f["upper"], 1),
                 "ppl": int(round(f["people"])), "co2": int(f["co2"]), "inBand": bool(f["in_band"]), "co2ok": bool(f["co2_ok"]),
                 "fan": int(f["fan"]), "kwhSetu": round(day_kwh, 2), "kwhBase": round(base_kwh, 2)})
Path(__file__).resolve().parent.parent.joinpath("data-src", "floor_office_delhi.json").write_text(
    json.dumps({"date": DATE, "time": "15:00", "zones": rows}))
print(sum(r["inBand"] for r in rows if r["ppl"] > 0), "of", sum(r["ppl"] > 0 for r in rows), "occupied zones in band;",
      sum(r["co2ok"] for r in rows), "co2 ok;", round(sum(r["kwhSetu"] for r in rows)), "vs", round(sum(r["kwhBase"] for r in rows)))
