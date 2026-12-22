// "What SETU would do today in your city": shared by the landing page and /live.
// Rules are the same numbers as setu_sim config/assumptions.yaml.
import DAILY from "../data/daily_savings_office.json";
export const TODAY_RULES = {
  setpointMin: 24, setpointMax: 28, fanFirstAbove: 24, co2Limit: 1000, pm25Limit: 60,
  imacSlope: 0.28, imacIntercept: 17.87, half: 3.5,
  precool: [[0, 0], [32, -0.5], [36, -1.0], [40, -1.5]] as [number, number][],
  precoolWindow: "16:00 to 17:00", workHours: [9, 19] as [number, number],
};

export type Today = {
  place: string;
  checked: string;
  outdoorMean30: number;   // °C, running mean of the last 30 days
  neutral: number;         // IMAC neutral temperature, °C
  bandLo: number; bandHi: number;
  todayMax: number; tomorrowMax: number;
  precool: number;         // °C, 0 = none
  pmNow: number;           // µg/m³, NaN when missing
  pmWorkMax: number;       // µg/m³ peak in working hours today, NaN when missing
  smog: boolean;
  checkedAt: Date;
  weekend: boolean;        // today is Saturday or Sunday in IST
};

const R = TODAY_RULES;

export async function getToday(city: string): Promise<Today> {
  const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&countryCode=IN&language=en&format=json`)).json();
  const p = g.results?.[0];
  if (!p) throw new Error(`Could not find "${city}" in India.`);
  const [w, aq] = await Promise.all([
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&daily=temperature_2m_max,temperature_2m_mean&past_days=30&forecast_days=2&timezone=Asia%2FKolkata`).then((r) => r.json()),
    fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.latitude}&longitude=${p.longitude}&hourly=pm2_5&forecast_days=2&timezone=Asia%2FKolkata`).then((r) => r.json()),
  ]);
  const means: number[] = w.daily.temperature_2m_mean, maxes: number[] = w.daily.temperature_2m_max;
  const past = means.slice(0, 30).filter((v) => v != null);
  const rm = past.reduce((a, b) => a + b, 0) / past.length;
  const n = R.imacSlope * rm + R.imacIntercept, todayMax = maxes[30], tomorrowMax = maxes[31];
  const depth = [...R.precool].reverse().find(([t]) => todayMax >= t)?.[1] ?? 0;
  const hours: string[] = aq.hourly?.time ?? [], pm: (number | null)[] = aq.hourly?.pm2_5 ?? [];
  const nowIdx = Math.max(0, hours.findIndex((t) => new Date(t + ":00+05:30").getTime() > Date.now()) - 1);
  const pmNow = pm[nowIdx] ?? NaN;
  const work = pm.slice(0, 24).filter((v, i) => v != null && i >= R.workHours[0] && i < R.workHours[1]) as number[];
  return {
    place: p.name + (p.admin1 && p.admin1 !== p.name ? ", " + p.admin1 : ""),
    checked: new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) + " IST",
    outdoorMean30: rm, neutral: n, bandLo: n - R.half, bandHi: n + R.half,
    todayMax, tomorrowMax, precool: depth,
    pmNow, pmWorkMax: work.length ? Math.max(...work) : NaN,
    smog: pmNow > R.pm25Limit,
    checkedAt: new Date(),
    weekend: ["Sat", "Sun"].includes(new Date().toLocaleString("en-IN", { weekday: "short", timeZone: "Asia/Kolkata" })),
  };
}

// ---- Today's estimated savings, from the SETU model's full-year working-day runs ----
// Median working day per 2 °C band of daily high; linear between band midpoints, clamped at the ends.
export const DAILY_NOTE = DAILY.note;
export const REF_M2 = DAILY.floorM2;
export type Savings = { kwhSaved: number; rsSaved: number; kgCo2: number; pctLess: number };

export function savingsFor(highC: number, floorM2 = REF_M2): Savings {
  const b = DAILY.bands as number[][];
  const mids = b.map(([f, t]) => (f + t) / 2);
  const col = (i: number) => {
    if (highC <= mids[0]) return b[0][i];
    if (highC >= mids[mids.length - 1]) return b[b.length - 1][i];
    const j = mids.findIndex((m) => m > highC);
    const w = (highC - mids[j - 1]) / (mids[j] - mids[j - 1]);
    return b[j - 1][i] + w * (b[j][i] - b[j - 1][i]);
  };
  const k = floorM2 / REF_M2, kwhNormal = col(2), kwhSaved = col(3), rsSaved = col(4);
  const r = (v: number, to: number) => Math.round(v / to) * to;
  return {
    kwhSaved: r(kwhSaved * k, 10),
    rsSaved: r(rsSaved * k, 100),
    kgCo2: r(kwhSaved * DAILY.kgCo2PerKwh * k, 10),
    pctLess: Math.round((100 * kwhSaved) / kwhNormal),
  };
}

export const fmtChecked = (d: Date) =>
  d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).replace(/\b(am|pm)\b/, (m) => m.toUpperCase()) + " IST";
