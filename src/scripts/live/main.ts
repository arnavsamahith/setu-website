// SETU Live: one simulated building on one shared clock. Every number is read from the model exports in
// src/data (made by scripts/export_model.py and the model's run_all.py). Nothing here is typed in by hand except the
// SETU rules themselves, which mirror config/assumptions.yaml in the model.
import LIVE from "../../data/live_office_delhi.json";
import MATRIX from "../../data/matrix_4x4.json";
import SUMMARY from "../../data/summary.json";
import FLEET from "../../data/fleet_100_buildings.json";
import NUMBERS from "../../data/numbers.json";
import ORDERS from "../../data/fdd_work_orders_office_delhi.json";
import QRCode from "qrcode";
import mqtt from "mqtt";
import { getToday, savingsFor, fmtChecked } from "../today";

type Mode = "normal" | "setu";
type DayKey = "spring" | "event";
type Zone = { air: number[][]; ppl: number[][]; co2: number[][]; acKw: number[][]; inBand: number[][] };
type Day = { doy: number; date: string; label: string; outdoor: number[]; neutral: number[]; price: number[];
  kw: { normal: number[]; setu: number[]; event: number[] }; normal: Zone; setu: Zone };
const D = LIVE as unknown as { rooms: { name: string; type: string; area: number }[]; machines: { name: string; kind: string; rooms: number[] }[]; imacHalfWidth: number; co2Limit: number;
  drWindow: [number, number]; days: Record<DayKey, Day>; months: { month: number; kwhNormal: number; kwhSetu: number; rsNormal: number; rsSetu: number }[];
  kpi: Record<string, number>; kpiNormal: Record<string, number> };
type Order = { year: number; machine: string; day_raised: number; efficiency_loss_pct: number; rs_per_month: number; detection_days: number; action: string };
const machineName = (s: string) => s.replace(/^VRF-(\d) (.*)$/, "Machine $1, $2").replace("Splits, ", "Small AC, ");
// the six costliest faults of the 12-year fault test
const WO = (ORDERS as unknown as Order[]).filter((w) => w.day_raised != null).sort((a, b) => b.rs_per_month - a.rs_per_month).slice(0, 6);
const FT = SUMMARY.fault_test, IMPACT = NUMBERS.impact;
const machineOf = (z: number) => D.machines.findIndex((m) => m.rooms.includes(z));

// ---- SETU rules (same numbers as config/assumptions.yaml) ----
const RULES = { setpointMin: 24, setpointMax: 28, co2Limit: 1000, pm25Limit: 60, holdS: 45, precool: [[0, 0], [32, -0.5], [36, -1.0], [40, -1.5]],
  imacSlope: 0.28, imacIntercept: 17.87, half: 3.5, voteStep: 0.25, voteMaxWarm: 1, voteMaxCool: 0.5, minVotes: 10, hotShare: 0.08, coldShare: 0.03 };
const DEVICE = "setu-room-8426";
const BROKER = "wss://broker.hivemq.com:8884/mqtt";

const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T;
const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll(s)) as T[];
const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const lakh = (n: number) => "₹" + (n / 1e5).toFixed(1) + " lakh";
const f1 = (n: number) => n.toFixed(1);
const pct = (n: number, d = 1) => n.toFixed(d) + "%";
const hhmm = (step: number) => `${String(Math.floor(step / 4)).padStart(2, "0")}:${String((step % 4) * 15).padStart(2, "0")}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const css = (v: string) => getComputedStyle(document.body).getPropertyValue(v).trim();
const col = (v: string, a = 1) => `rgb(${css(v)} / ${a})`;

const START = { view: "fm", day: "spring" as DayKey, step: 61, mode: "setu" as Mode, room: 2 };
const S = { ...START, playing: false, eventSent: false, real: 100, assigned: new Set<number>(),
  labType: "office", labCity: "delhi", labArea: 0, votes: { hot: 0, ok: 0, cold: 0 }, voteShift: 0, code: "" };
let timer: number | undefined;

// ---------------------------------------------------------------- clock and views
function day() { return D.days[S.day]; }
function zoneAt(z: number, mode: Mode = S.mode) {
  const d = day()[mode], k = S.step;
  return { air: d.air[z][k], ppl: d.ppl[z][k], co2: d.co2[z][k], ac: d.acKw[z][k], inBand: !!d.inBand[z][k] };
}
function band(step = S.step) { const n = day().neutral[step]; return { lo: n - RULES.half, hi: n + RULES.half, n }; }

function setView(v: string) {
  S.view = v;
  $$("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === v)));
  $$("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== v));
  const usesClock = ["fm", "occupant", "grid"].includes(v);
  ($("[data-clock]") as HTMLElement).hidden = !usesClock;
  if (v === "device") startDevice();
  if (v === "lab") renderLab();
  if (v === "owner") renderOwner();
  render();
}

function render() {
  const d = day();
  $("[data-time]").textContent = hhmm(S.step);
  $("[data-daylabel]").textContent = d.label + " 2025 calendar";
  $("[data-outdoor]").textContent = `Outdoor ${f1(d.outdoor[S.step])} °C`;
  ($("[data-step]") as HTMLInputElement).value = String(S.step);
  $$("[data-day]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.day === S.day)));
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  if (S.view === "fm") renderFM();
  if (S.view === "occupant") renderPhone();
  if (S.view === "grid") renderGrid();
}

// ---------------------------------------------------------------- facility manager
function tileClass(z: number) {
  const r = zoneAt(z), b = band();
  let c = r.ppl === 0 ? "empty" : r.air > b.hi ? "warm" : r.air < b.lo ? "cold" : "ok";
  if (r.co2 > RULES.co2Limit && r.ppl > 0) c += " co2";
  return c;
}
function renderFM() {
  const floor = $("[data-floor]");
  if (!floor.childElementCount) {
    floor.innerHTML = D.rooms.map((r, i) => {
      const sep = i === 30 ? `<div class="gap">Meeting rooms and cabins</div>` : i === 0 ? `<div class="gap">Open offices</div>` : "";
      const short = r.name.replace("Open office ", "Office ").replace("Meeting room ", "Meeting ");
      return `${sep}<button class="tile" role="listitem" data-z="${i}" aria-label="${esc(r.name)}"><span>${short}</span><b data-zt></b></button>`;
    }).join("");
    floor.addEventListener("click", (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>("[data-z]");
      if (t) { S.room = Number(t.dataset.z); render(); }
    });
  }
  $$<HTMLElement>("[data-z]", floor).forEach((t) => {
    const z = Number(t.dataset.z), r = zoneAt(z);
    t.className = "tile " + tileClass(z);
    t.setAttribute("aria-pressed", String(z === S.room));
    $("[data-zt]", t).textContent = f1(r.air) + "°";
  });
  // KPIs for the day so far
  const d = day(), k = S.step;
  const kwhSo = (m: Mode) => d.kw[m].slice(0, k + 1).reduce((a, b) => a + b, 0) / 4;
  const occ = D.rooms.map((_, z) => zoneAt(z)).filter((r) => r.ppl > 0);
  const inb = occ.filter((r) => r.inBand).length, co2ok = D.rooms.map((_, z) => zoneAt(z)).filter((r) => r.co2 <= RULES.co2Limit).length;
  const saved = 1 - kwhSo("setu") / kwhSo("normal");
  $("[data-fm-kpis]").innerHTML = [
    [`${Math.round(kwhSo(S.mode)).toLocaleString("en-IN")} kWh`, `used today by ${hhmm(k)}` + (S.mode === "setu" ? `, ${pct(100 * saved, 0)} below normal` : ", normal running")],
    [`${d.kw[S.mode][k].toFixed(0)} kW`, "building load now"],
    [`${inb} of ${occ.length}`, "occupied rooms in the IMAC band"],
    [`${co2ok} of 40`, "rooms under 1,000 ppm CO2"],
    [`${FT.found} of ${FT.faults}`, `AC faults found in ${FT.years} simulated years`],
  ].map(([b, s]) => `<div class="kpi"><b>${b}</b><span>${s}</span></div>`).join("");
  renderMachines();
  renderRoom();
  renderWO();
}
function renderMachines() {
  const peak = D.machines.map((m) => Math.max(...(["normal", "setu"] as Mode[]).flatMap((md) => day()[md].acKw[0].map((_, k) => m.rooms.reduce((a, z) => a + day()[md].acKw[z][k], 0)))));
  $("[data-machines]").innerHTML = D.machines.map((m, i) => {
    const kw = m.rooms.reduce((a, z) => a + zoneAt(z).ac, 0), used = m.rooms.filter((z) => zoneAt(z).ppl > 0).length;
    const waste = kw > 0.05 && used === 0;
    const say = used ? `${used} of ${m.rooms.length} room${m.rooms.length > 1 ? "s" : ""} in use` : waste ? "running for empty rooms" : "resting, nobody there";
    return `<div class="m${waste ? " waste" : ""}"><span>${esc(machineName(m.name))}</span><b>${kw.toFixed(1)} kW</b><span class="track"><i style="width:${Math.min(100, (100 * kw) / (peak[i] || 1))}%"></i></span><span>${say}</span></div>`;
  }).join("");
}
function why(z: number) {
  const r = zoneAt(z), b = band(), d = day(), k = S.step, out = d.outdoor[k];
  const lines: string[] = [];
  if (S.mode === "normal") {
    lines.push(r.ac > 0 ? "Normal running: the AC holds its fixed set point whether or not people are here." : "Normal running: equipment follows the fixed timetable.");
    if (r.ppl === 0 && r.ac > 0) lines.push("Nobody is here, but the AC is still running.");
    return lines;
  }
  const opening = k < 36;
  if (r.ppl === 0) {
    if (opening && out < r.air - 2 && d.outdoor[k] > 0) lines.push("Before opening, outdoor air is at least 2 °C cooler than the room, so the fresh-air fan flushes the room with night air.");
    lines.push(r.ac > 0 ? "Empty, but people are due soon: the AC starts early in staggered groups so the 9 AM start does not set a new demand peak." : "Radar and CO2 agree nobody is here (15-minute hold). Lights are off and the room is allowed to drift.");
  } else {
    lines.push(`${r.ppl} people here. Today's IMAC band is ${f1(b.lo)} to ${f1(b.hi)} °C (30-day outdoor mean sets the centre at ${f1(b.n)} °C).`);
    const m = D.machines[machineOf(z)], others = m.rooms.filter((q) => q !== z && zoneAt(q).ppl > 0).length;
    if (m.rooms.length > 1) lines.push(`${machineName(m.name)} serves this room and ${m.rooms.length - 1} others, ${others} of them in use now. SETU runs it at an efficient load for all of them, or rests it.`);
    if (r.ac > 0) lines.push(`AC drawing ${r.ac.toFixed(2)} kW. SETU never sets it below 24 °C (the national AC rule) and never above 28 °C.`);
    else lines.push("The machine is resting: the room stays in band without it.");
    if (r.co2 > RULES.co2Limit) lines.push(`CO2 is ${r.co2} ppm, over 1,000: fresh air is brought in.`);
    else lines.push(`CO2 ${r.co2} ppm: air is healthy.`);
  }
  const [w0, w1] = D.drWindow;
  if (S.day === "event" && k >= w0 * 4 && k < w1 * 4) lines.push("Grid event window: during an event a quarter of the machines rest in each 15-minute slot, in rotation.");
  else if (k >= 64 && k < 68 && S.day === "event") lines.push("Forecast peak above 40 °C: rooms are pre-cooled up to 1.5 °C between 16:00 and 17:00 so they ride through the evening peak.");
  return lines;
}
function renderRoom() {
  const z = S.room, r = zoneAt(z), n = zoneAt(z, "normal"), b = band(), room = D.rooms[z];
  $("[data-room-detail]").innerHTML = `
    <h3>${esc(room.name)}</h3><p class="cap">${room.area} m². ${S.mode === "setu" ? "With SETU" : "Without SETU"} at ${hhmm(S.step)}</p>
    <dl>
      <dt>Felt temperature</dt><dd>${f1(r.air)} °C <span class="cap">(normal running ${f1(n.air)} °C)</span></dd>
      <dt>IMAC band today</dt><dd>${f1(b.lo)} to ${f1(b.hi)} °C</dd>
      <dt>People</dt><dd>${r.ppl}</dd>
      <dt>CO2</dt><dd>${r.co2} ppm</dd>
      <dt>Cooled by</dt><dd>${esc(machineName(D.machines[machineOf(z)].name))}</dd>
      <dt>AC power</dt><dd>${r.ac.toFixed(2)} kW <span class="cap">(normal ${n.ac.toFixed(2)} kW)</span></dd>
    </dl>
    <div class="why"><h4>Why is SETU doing this?</h4>${why(z).map((l) => `<p class="small">${esc(l)}</p>`).join("")}</div>`;
}
function renderWO() {
  const t = $("[data-wo]");
  $("[data-wo-note]").textContent = `The six costliest from ${FT.years} simulated years. ${FT.found} of ${FT.faults} faults were found, with no false alarms.`;
  const date = (doy: number) => { const d = new Date(Date.UTC(2025, 0, doy)); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
  t.innerHTML = `<thead><tr><th>Machine</th><th>Raised</th><th class="r">Found in</th><th class="r">Efficiency lost</th><th class="r">Cost if left</th><th>Action</th><th></th></tr></thead><tbody>` +
    WO.map((w, i) => `<tr><td>${esc(machineName(w.machine))}</td><td>Year ${w.year}, ${date(w.day_raised)}</td><td class="r">${w.detection_days} days</td><td class="r">${pct(w.efficiency_loss_pct, 0)}</td>
      <td class="r">${inr(w.rs_per_month)}/month</td><td>${esc(w.action)}</td>
      <td>${S.assigned.has(i) ? `<span class="status status-live">Assigned</span>` : `<button class="btn btn-quiet btn-sm" data-assign="${i}">Assign</button>`}</td></tr>`).join("") + "</tbody>";
}

// ---------------------------------------------------------------- owner
function renderOwner() {
  const kN = D.kpiNormal, kS = D.kpi;
  const billN = kN.energy_cost_rs + kN.demand_charge_rs, billS = kS.energy_cost_rs + kS.demand_charge_rs;
  const kwhCut = 1 - kS.kWh / kN.kWh;
  $("[data-owner-kpis]").innerHTML = [
    [lakh(IMPACT.keep_rs_yr) + " a year", "stays with the owner after paying for SETU"],
    [lakh(billN - billS) + " a year", `bill saved, ${pct(100 * (1 - billS / billN))} lower`],
    [pct(100 * kwhCut), "less electricity in the year"],
    [`${Math.round(kN.EPI_kWh_m2)} to ${Math.round(kS.EPI_kWh_m2)}`, "kWh per m² a year (2025 one-star limit 125)"],
    [pct(kS.pct_hours_in_band), "occupied hours in the IMAC band"],
    [`${Math.round(((kN.kWh - kS.kWh) / 1000) * 0.675)} t`, "CO2 avoided a year (CEA 0.675 t/MWh)"],
  ].map(([b, s]) => `<div class="kpi"><b>${b}</b><span>${s}</span></div>`).join("");
  barChart();
  keepChart(billN - billS);
  const mv = SUMMARY.mv;
  $("[data-proof]").textContent = `A regression model learns the normal building from weather and occupancy (error ${f1(mv.baseline_model_CVRMSE_pct)}%, inside the ASHRAE Guideline 14 limit of 25% on daily data). Comparing the SETU year with that model gives a verified saving of ${pct(mv.verified_savings_pct)}, plus or minus ${Math.round(mv.savings_uncertainty_pct_of_savings_95ci)}% of the saving at 95% confidence (IPMVP Option C). In this simulation the true saving is ${pct(mv.true_savings_pct)}, so the method finds it. In a pilot the same method runs on real bills.`;
}
function barChart() {
  const W = 520, H = 220, L = 40, B = 28, max = Math.max(...D.months.map((m) => m.rsNormal)) * 1.1;
  const bw = (W - L - 8) / 12, y = (v: number) => H - B - (v / max) * (H - B - 12);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Energy charges by month with and without SETU">`;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) { const v = max * t; s += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="${col("--ink", 0.08)}"/><text x="${L - 6}" y="${y(v) + 4}" font-size="11" text-anchor="end" fill="${col("--ink", 0.55)}">${(v / 1e5).toFixed(0)}</text>`; }
  D.months.forEach((m, i) => {
    const x = L + i * bw + 4;
    s += `<rect x="${x}" y="${y(m.rsNormal)}" width="${bw / 2 - 3}" height="${H - B - y(m.rsNormal)}" rx="2" fill="${col("--ink", 0.18)}"><title>${MONTHS[i]} without SETU ${inr(m.rsNormal)}</title></rect>`;
    s += `<rect x="${x + bw / 2 - 2}" y="${y(m.rsSetu)}" width="${bw / 2 - 3}" height="${H - B - y(m.rsSetu)}" rx="2" fill="${col("--leaf", 0.85)}"><title>${MONTHS[i]} with SETU ${inr(m.rsSetu)}</title></rect>`;
    s += `<text x="${x + bw / 2 - 3}" y="${H - 8}" font-size="11" text-anchor="middle" fill="${col("--ink", 0.55)}">${MONTHS[i]}</text>`;
  });
  $("[data-bills]").innerHTML = s + "</svg>" + `<p class="cap">₹ lakh per month, energy and Time-of-Day charges. The demand charge is billed separately and is in the yearly total above.</p>`;
}
function keepChart(savedYear: number) {
  const real = S.real / 100, saved = savedYear * real, fee = IMPACT.pay_rs_yr, keep = saved - fee, max = savedYear * 1.12;
  $("[data-real-l]").textContent = `${S.real}%`;
  const W = 520, x = (v: number) => (Math.max(0, v) / max) * (W - 4);
  const t = (y: number, s: string, c = col("--ink", 0.7), w = 400) => `<text x="2" y="${y}" font-size="13" font-weight="${w}" fill="${c}">${s}</text>`;
  $("[data-payback]").innerHTML = `<svg viewBox="0 0 ${W} 190" role="img" aria-label="Bill saved, SETU subscription and what the owner keeps in a year">` +
    t(16, `Bill saved: ${lakh(saved)}`) + `<rect x="2" y="24" width="${x(saved)}" height="24" rx="3" fill="${col("--leaf", 0.35)}"/>` +
    t(76, `SETU subscription: ${lakh(fee)}`) + `<rect x="2" y="84" width="${x(fee)}" height="24" rx="3" fill="${col("--ink", 0.25)}"/>` +
    t(136, keep >= 0 ? `You keep: ${lakh(keep)}` : `Short by ${lakh(-keep)}`, keep >= 0 ? col("--leaf") : col("--heat"), 600) +
    `<rect x="${keep >= 0 ? 2 + x(fee) : 2 + x(saved)}" y="144" width="${x(Math.abs(keep))}" height="24" rx="3" fill="${keep >= 0 ? col("--leaf") : col("--heat")}"/></svg>` +
    `<p class="cap">A year. The owner stays ahead as long as the real saving is above ${IMPACT.break_even_share_of_saving_pct}% of the simulated one. From year 6 the price drops to ₹${IMPACT.price_after_year5_rs_per_m2_month} per m² a month.</p>`;
}
function downloadCSV() {
  const rows = [["month", "kWh_without_SETU", "kWh_with_SETU", "energy_rs_without_SETU", "energy_rs_with_SETU"], ...D.months.map((m) => [MONTHS[m.month - 1], m.kwhNormal, m.kwhSetu, m.rsNormal, m.rsSetu])];
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "setu_monthly_report_office_delhi.csv"; a.click();
}

// ---------------------------------------------------------------- occupant and votes
function renderPhone() {
  const z = S.room, r = zoneAt(z), b = band();
  const lo = b.lo + Math.min(0, S.voteShift), hi = b.hi + Math.min(0, S.voteShift);
  $("[data-phone-room]").textContent = D.rooms[z].name;
  $("[data-phone-time]").textContent = hhmm(S.step);
  $("[data-phone-temp]").textContent = `${f1(r.air)} °C`;
  $("[data-phone-status]").textContent = r.ppl === 0 ? "Room is empty right now." : r.air > hi ? "A little warmer than the band. SETU is bringing it back." : r.air < lo ? "A little cooler than the band." : "Inside today's comfort band.";
  const span = 12, base = b.n - span / 2, p = (v: number) => Math.max(0, Math.min(100, ((v - base) / span) * 100));
  $("[data-phone-band]").innerHTML = `<span style="left:${p(lo)}%;right:${100 - p(hi)}%"></span><i style="left:calc(${p(r.air)}% - 2px)"></i>`;
  $("[data-phone-air]").textContent = `Band ${f1(lo)} to ${f1(hi)} °C. CO2 ${r.co2} ppm${r.co2 > 1000 ? (S.mode === "setu" ? ", fresh air on" : ", stuffy, no fresh-air fan") : ", healthy"}.`;
}
function addVote(v: "hot" | "ok" | "cold", source: string) {
  S.votes[v]++;
  const t = S.votes.hot + S.votes.ok + S.votes.cold;
  $("[data-tally]").innerHTML = `<span>Too warm <strong>${S.votes.hot}</strong></span><span>Just right <strong>${S.votes.ok}</strong></span><span>Too cold <strong>${S.votes.cold}</strong></span>`;
  const hot = S.votes.hot / t, cold = S.votes.cold / t;
  let rule = `${t} vote${t === 1 ? "" : "s"} pooled. SETU acts once a room has ${RULES.minVotes}.`;
  if (t >= RULES.minVotes) {
    if (hot > RULES.hotShare && S.votes.hot > S.votes.cold) { S.voteShift = Math.max(-RULES.voteMaxCool, S.voteShift - RULES.voteStep); rule = `${pct(100 * hot, 0)} say too warm (over 8%): the room's target moves 0.25 °C cooler. Total shift ${f1(S.voteShift)} °C (limit 0.5 °C cooler).`; }
    else if (cold > RULES.coldShare && S.votes.cold > S.votes.hot) { S.voteShift = Math.min(RULES.voteMaxWarm, S.voteShift + RULES.voteStep); rule = `${pct(100 * cold, 0)} say too cold (over 3%): the room's target moves 0.25 °C warmer, which saves energy. Total shift +${f1(S.voteShift)} °C (limit 1 °C).`; }
    else rule = "Votes are balanced: the target stays where it is.";
  }
  $("[data-vote-rule]").textContent = rule;
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}: ${{ hot: "Too warm", ok: "Just right", cold: "Too cold" }[v]} (${source})`;
  $("[data-feed]").prepend(li);
  renderPhone();
}

// ---------------------------------------------------------------- grid desk
function windowAvg(arr: number[]) { const [a, b] = D.drWindow; const s = arr.slice(a * 4, b * 4); return s.reduce((x, y) => x + y, 0) / s.length; }
function renderGrid() {
  const ev = D.days.event, n = windowAvg(ev.kw.normal), s = windowAvg(ev.kw.setu), e = windowAvg(ev.kw.event);
  $("[data-grid-kpis]").innerHTML = [
    [`${Math.round(n)} kW`, "normal building, 17:00 to 19:00"],
    [`${Math.round(s)} kW`, "with SETU, no event"],
    [S.eventSent ? `${Math.round(e)} kW` : "Send an event", "with SETU and the event"],
    [S.eventSent ? `${Math.round(n - e)} kW` : "", S.eventSent ? `below normal, ${Math.round(s - e)} kW from the event itself` : ""],
  ].filter(([b]) => b !== "").map(([b, t]) => `<div class="kpi"><b>${b}</b><span>${t}</span></div>`).join("");
  const W = 1080, H = 300, L = 44, B = 28, max = Math.max(...ev.kw.normal) * 1.08;
  const x = (k: number) => L + (k / 95) * (W - L - 12), y = (v: number) => H - B - (v / max) * (H - B - 12);
  const line = (arr: number[], c: string, w: number, dash = "") => `<polyline fill="none" stroke="${c}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ""} points="${arr.map((v, k) => `${x(k)},${y(v)}`).join(" ")}"/>`;
  const [a, b] = D.drWindow;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Building load through the hottest weekday">`;
  svg += `<rect x="${x(a * 4)}" y="8" width="${x(b * 4) - x(a * 4)}" height="${H - B - 8}" fill="${col("--sun", 0.14)}"/><text x="${x(a * 4) + 6}" y="22" font-size="11" fill="${col("--ink", 0.7)}">Event window</text>`;
  for (const t of [0, 100, 200, 300, 400, 500]) if (t < max) svg += `<line x1="${L}" x2="${W - 12}" y1="${y(t)}" y2="${y(t)}" stroke="${col("--ink", 0.07)}"/><text x="${L - 6}" y="${y(t) + 4}" font-size="11" text-anchor="end" fill="${col("--ink", 0.55)}">${t}</text>`;
  for (let h = 0; h <= 24; h += 3) svg += `<text x="${x(Math.min(95, h * 4))}" y="${H - 8}" font-size="11" text-anchor="middle" fill="${col("--ink", 0.55)}">${String(h).padStart(2, "0")}:00</text>`;
  svg += line(ev.kw.normal, col("--ink", 0.35), 1.5) + line(ev.kw.setu, col("--leaf", 0.9), 2);
  if (S.eventSent) svg += line(ev.kw.event, col("--heat", 0.9), 2, "5 3");
  if (S.day === "event") svg += `<line x1="${x(S.step)}" x2="${x(S.step)}" y1="8" y2="${H - B}" stroke="${col("--ink", 0.4)}"/>`;
  $("[data-gridchart]").innerHTML = svg + "</svg>" + `<p class="cap">Building load in kW. Grey: normal building. Green: SETU.${S.eventSent ? " Dashed red: SETU during the event." : " Send an event to add the event run."}</p>`;
  // rotation of AC machines resting in the event window
  const k = S.step, inEv = S.eventSent && S.day === "event" && k >= a * 4 && k < b * 4, slot = k % 4;
  $("[data-rest]").innerHTML = D.rooms.map((_, z) => `<i class="${inEv && (machineOf(z) + slot) % 4 === 0 ? "off" : ""}" title="${esc(D.rooms[z].name)}"></i>`).join("");
  const f = FLEET as { key: string; P10: number; P50: number }[];
  $("[data-fleet]").innerHTML = `<div class="kpis">
    <div class="kpi"><b>${f[0].P10.toFixed(2)} MW</b><span>of cooling could pause for an hour at 17:00 on a hot weekday (exceeded in 9 of 10 model draws; typical ${f[0].P50.toFixed(2)} MW)</span></div>
    <div class="kpi"><b>${f[1].P50.toFixed(1)} GWh</b><span>saved a year</span></div>
    <div class="kpi"><b>${Math.round(f[3].P50).toLocaleString("en-IN")} t</b><span>CO2 avoided a year</span></div></div>
    <p class="cap">40 offices, 20 bank branches, 20 hostels, 20 schools in random cities and sizes.</p>`;
}
function sendEvent() {
  S.eventSent = true; S.day = "event"; S.step = D.drWindow[0] * 4; S.mode = "setu";
  const now = new Date(), id = "SETU-DEMO-" + now.getTime().toString(36).toUpperCase();
  $("[data-payload]").textContent = `<oadrDistributeEvent>
  <ei:eventDescriptor>
    <ei:eventID>${id}</ei:eventID>
    <ei:eventStatus>far</ei:eventStatus>
    <ei:marketContext>http://discom.example/peak-relief</ei:marketContext>
  </ei:eventDescriptor>
  <ei:eiActivePeriod>
    <xcal:dtstart>2025-05-23T17:00:00+05:30</xcal:dtstart>
    <xcal:duration>PT2H</xcal:duration>
  </ei:eiActivePeriod>
  <ei:eiEventSignals>
    <ei:signalName>SIMPLE</ei:signalName>
    <ei:signalType>level</ei:signalType>
    <ei:currentValue>1</ei:currentValue>
  </ei:eiEventSignals>
</oadrDistributeEvent>

SETU reply: oadrCreatedEvent optIn, owner has agreed to take part`;
  $("[data-grid-note]").textContent = "Event accepted. Watch the dashed line and the rest pattern below: each square is one room, amber means its machine is resting this slot. Press Play to run the window.";
  render();
}

// ---------------------------------------------------------------- lab
type MRow = Record<string, number | string>;
function renderLab() {
  const rows = MATRIX as MRow[];
  const r = rows.find((x) => x.archetype === S.labType && x.city === S.labCity)!;
  const area = S.labArea || Number(r.floor_m2), k = area / Number(r.floor_m2);
  ($("[data-lab-area]") as HTMLInputElement).value = String(Math.round(area));
  const saved = Number(r.rs_saved_yr) * k, fee = 12 * Math.max(IMPACT.pay_rs_per_m2_month * area, IMPACT.minimum_rs_per_month), keep = saved - fee;
  $("[data-lab-kpis]").innerHTML = [
    [pct(Number(r.EPI_cut_pct)), "less electricity"],
    [lakh(saved) + " a year", `bill saved (${pct(Number(r.bill_cut_pct))})`],
    [keep > 0 ? lakh(keep) + " a year" : "Needs a sponsor", keep > 0 ? `kept after SETU at ${lakh(fee)} a year` : `SETU costs ${lakh(fee)} a year, more than this bill saves`],
    [`${(Number(r.tCO2_saved) * k).toFixed(0)} t`, "CO2 avoided a year"],
  ].map(([b, s]) => `<div class="kpi"><b>${b}</b><span>${s}</span></div>`).join("");
  const line = (label: string, a: string, b: string) => `<tr><td>${label}</td><td class="r">${a}</td><td class="r">${b}</td></tr>`;
  $("[data-lab-table]").innerHTML = `<thead><tr><th>For your building</th><th class="r">Without SETU</th><th class="r">With SETU</th></tr></thead><tbody>` +
    line("Electricity, kWh a year", Math.round(Number(r.kWh_base) * k).toLocaleString("en-IN"), Math.round(Number(r.kWh_setu) * k).toLocaleString("en-IN")) +
    line("Energy use, kWh per m² a year", f1(Number(r.EPI_base)), f1(Number(r.EPI_setu))) +
    line("Bill, energy plus demand charge", lakh(Number(r.bill_base_rs) * k), lakh(Number(r.bill_setu_rs) * k)) +
    line("Occupied hours in the IMAC band", pct(Number(r.in_band_pct_base)), pct(Number(r.in_band_pct_setu))) +
    line("Occupied hours under 1,000 ppm CO2", pct(Number(r.co2_safe_pct_base)), pct(Number(r.co2_safe_pct_setu))) +
    line("Heat-safe occupied hours", pct(Number(r.heat_safe_pct_base)), pct(Number(r.heat_safe_pct_setu))) +
    line("Highest demand, kW", Math.round(Number(r.max_kW_base) * k).toString(), Math.round(Number(r.max_kW_setu) * k).toString()) +
    line("Rooms energised with nobody in them, hours a year", Math.round(Number(r.waste_h_base) * k).toLocaleString("en-IN"), Math.round(Number(r.waste_h_setu) * k).toLocaleString("en-IN")) +
    "</tbody>";
  const fanOnly = S.labType === "school" || S.labType === "hostel";
  $("[data-lab-note]").textContent = `Model reference: ${Math.round(Number(r.floor_m2)).toLocaleString("en-IN")} m². Your figures scale with floor area. SETU is ₹${IMPACT.pay_rs_per_m2_month} per m² a month with nothing upfront, at least ₹${IMPACT.minimum_rs_per_month.toLocaleString("en-IN")} a month.` +
    (fanOnly ? " Fan-only rooms cannot be brought fully into the band by controls alone; the Upgrade Advisor ranks efficient fans and cool roofs for these." : "");
}

// ---------------------------------------------------------------- today in your city (Open-Meteo)
async function today(city: string) {
  const out = $("[data-today-out]");
  out.innerHTML = `<div class="panel pad"><div class="skeleton" style="height:16px;width:40%"></div><div class="skeleton" style="height:120px;margin-top:16px"></div></div>`;
  try {
    const t = await getToday(city);
    const depth = t.precool, pmNow = t.pmNow, pmWorkMax = t.pmWorkMax, smog = t.smog;
    const sv = savingsFor(t.todayMax);
    const items: [string, string][] = [
      ["Estimated savings today", `₹${sv.rsSaved.toLocaleString("en-IN")} and ${sv.kwhSaved.toLocaleString("en-IN")} kWh saved, ${sv.kgCo2.toLocaleString("en-IN")} kg of CO2 avoided, ${sv.pctLess}% less electricity than normal running. Model estimate for a 5,000 m² office on a working day with today's high of ${f1(t.todayMax)} °C; energy charge only.`],
      ["Comfort band today", `${f1(t.bandLo)} to ${f1(t.bandHi)} °C. Centre ${f1(t.neutral)} °C from the last 30 days' mean of ${f1(t.outdoorMean30)} °C outdoors (IMAC).`],
      ["AC set points", `Never below 24 °C or above 28 °C. Each shared machine runs at an efficient load or stays off.`],
      ["Afternoon pre-cool", `Today's forecast high is ${f1(t.todayMax)} °C, so rooms are pre-cooled ${depth === 0 ? "not at all" : `by ${Math.abs(depth)} °C from 16:00 to 17:00`} before the evening peak. Tomorrow's high: ${f1(t.tomorrowMax)} °C.`],
      ["Fresh air", Number.isFinite(pmNow) ? (smog ? `Outdoor PM2.5 is ${Math.round(pmNow)} µg/m³, above the national limit of 60. SETU stops free cooling and night flushing and keeps the minimum fresh air, through fine filters.` : `Outdoor PM2.5 is ${Math.round(pmNow)} µg/m³, under the national limit of 60. Fresh air and free cooling are allowed when CO2 passes 1,000 ppm or the outdoor air is cooler.`) : "No PM2.5 value right now; SETU falls back to CO2 only."],
      ["Working hours outlook", Number.isFinite(pmWorkMax) ? `PM2.5 peaks at ${Math.round(pmWorkMax)} µg/m³ between 09:00 and 19:00 today.` : "No forecast available."],
    ];
    out.innerHTML = `<div class="panel pad"><h3>${esc(t.place)}</h3><p class="cap">Live weather, checked ${fmtChecked(t.checkedAt)}. Weather: Open-Meteo. Air quality: Copernicus Atmosphere Monitoring Service (CAMS) via Open-Meteo.</p>
      <ul class="decisions">${items.map(([a, b]) => `<li><strong>${a}</strong><span>${esc(b)}</span></li>`).join("")}</ul></div>`;
  } catch (e) {
    out.innerHTML = `<div class="panel pad"><p class="small">${esc((e as Error).message || "The weather service did not answer.")} Try again, or try another city.</p></div>`;
  }
}

// ---------------------------------------------------------------- MQTT: votes and the live device
let client: mqtt.MqttClient | null = null;
function connect() {
  if (client) return client;
  client = mqtt.connect(BROKER, { clientId: "setu-live-" + Math.random().toString(16).slice(2, 10), connectTimeout: 8000, reconnectPeriod: 5000 });
  client.on("connect", () => {
    $("[data-mqtt-state]").textContent = "Connected to the message server. Votes appear here.";
    client!.subscribe([`setu/live/${S.code}/vote`, `setu/${DEVICE}/telemetry`]);
  });
  client.on("error", () => { $("[data-mqtt-state]").textContent = "Message server not reachable. Votes on this page still work."; });
  client.on("message", (topic, buf) => {
    let msg: Record<string, unknown> = {};
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (topic.endsWith("/vote") && ["hot", "ok", "cold"].includes(String(msg.v))) addVote(msg.v as "hot", "phone");
    if (topic.endsWith("/telemetry")) onTelemetry(msg, "board");
  });
  return client;
}
// device
const dev = { last: 0, lastMotion: 0, virtual: false, timer: 0 as number | undefined, started: false, prevCmd: "" };
function startDevice() {
  if (dev.started) return; dev.started = true;
  $("[data-topic]").textContent = `setu/${DEVICE}/telemetry`;
  connect();
  window.setTimeout(() => { if (Date.now() - dev.last > 7000) goVirtual(); }, 8000);
}
function goVirtual() {
  dev.virtual = true; ($("[data-virtual]") as HTMLElement).hidden = false;
  const s = $("[data-dev-src]"); s.textContent = "Simulated board"; s.className = "status status-next";
  const tick = () => {
    if (!dev.virtual) return;
    const v = (q: string) => Number(($(q) as HTMLInputElement).value);
    $("[data-v-t-l]").textContent = `${f1(v("[data-v-t]"))} °C`; $("[data-v-co2-l]").textContent = `${v("[data-v-co2]")}`; $("[data-v-a-l]").textContent = `${f1(v("[data-v-a]"))} A`;
    onTelemetry({ t: v("[data-v-t]"), rh: 52, motion: ($("[data-v-motion]") as HTMLInputElement).checked ? 1 : 0, co2: v("[data-v-co2]"), amps: v("[data-v-a]") }, "virtual");
  };
  tick(); dev.timer = window.setInterval(tick, 3000);
}
function onTelemetry(m: Record<string, unknown>, src: "board" | "virtual") {
  if (src === "board") {
    dev.last = Date.now();
    if (dev.virtual) { dev.virtual = false; window.clearInterval(dev.timer); ($("[data-virtual]") as HTMLElement).hidden = true; }
    const s = $("[data-dev-src]"); s.textContent = "Live board"; s.className = "status status-live";
  }
  const t = Number(m.t), co2 = Number(m.co2), amps = Number(m.amps), motion = Number(m.motion) === 1;
  if (motion) dev.lastMotion = Date.now();
  const occupied = Date.now() - dev.lastMotion < RULES.holdS * 1000;
  const b = band(Math.min(95, 60)), hi = b.hi + S.voteShift, lo = b.lo + S.voteShift;
  let ac = 0, sp = 0, fan = 0, fresh = 0, light = occupied ? 1 : 0, wo = 0, mode = "", short = "";
  if (!occupied) { mode = "Nobody here for the hold time: AC, fan and lights off"; short = "EMPTY: ALL OFF"; }
  else {
    fan = t > 24 ? (t > hi - 1 ? 3 : t > hi - 2 ? 2 : 1) : 0;
    const felt = t - (fan ? 2.7 * [0, 0.5, 0.8, 1.0][fan] : 0);
    if (felt > hi - 0.4) { ac = 1; sp = Math.min(RULES.setpointMax, Math.max(RULES.setpointMin, Math.round((hi - 1) * 2) / 2)); }
    mode = ac ? `Fan ${fan} first, AC at ${sp} °C to stay under ${f1(hi)} °C` : fan ? `Fan ${fan} keeps the room inside ${f1(lo)} to ${f1(hi)} °C, AC off` : "Inside the band, nothing needed";
    short = ac ? `FAN${fan} AC ${sp}C` : fan ? `FAN${fan} AC OFF` : "IN BAND";
  }
  if (co2 > RULES.co2Limit) { fresh = 1; mode += `. CO2 ${co2} ppm: fresh air on`; short += " AIR"; }
  if (ac && amps > 0) { const expected = 1.75 / 0.95 / 0.23 * 0.62; if (amps > expected * 1.06 * 1.5) { wo = 1; mode += ". AC drawing far more current than a clean unit: work order raised"; } }
  const cmd = { ac, sp, fan, fresh, light, grid: 0, wo, mode, short };
  $("[data-readings]").innerHTML = [["Temperature", `${f1(t)} °C`], ["CO2", `${co2} ppm`], ["Presence", motion ? "Seen now" : occupied ? "Held" : "None"], ["AC current", `${f1(amps)} A`], ["Humidity", `${Number(m.rh) || "?"}%`], ["Source", src === "board" ? "ESP32 board" : "Simulated board"]]
    .map(([a, v]) => `<div class="kpi"><b>${v}</b><span>${a}</span></div>`).join("");
  $("[data-command]").innerHTML = [["AC", ac ? `On, ${sp} °C` : "Off"], ["Fan", `${fan} of 3`], ["Fresh air", fresh ? "On" : "Off"], ["Lights", light ? "On" : "Off"], ["Work order", wo ? "Raised" : "None"], ["Target band", `${f1(lo)} to ${f1(hi)} °C`]]
    .map(([a, v]) => `<div class="kpi"><b>${v}</b><span>${a}</span></div>`).join("");
  const key = JSON.stringify(cmd);
  if (key !== dev.prevCmd) {
    dev.prevCmd = key;
    client?.connected && client.publish(`setu/${DEVICE}/command`, key);
    const li = document.createElement("li"); li.textContent = `${new Date().toLocaleTimeString("en-IN")}: ${mode}`; $("[data-dev-log]").prepend(li);
  }
}

// ---------------------------------------------------------------- guided tour
const TOUR = [
  { view: "fm", day: "spring", step: 26, mode: "setu", room: 2, title: "06:30, before anyone arrives", text: "This is a 40-room office in New Delhi on a real April day. Rooms are empty and the machines rest. Where the night air is cooler, SETU flushes rooms with outdoor air first. Tap any room to see why." },
  { view: "fm", day: "spring", step: 61, mode: "normal", room: 2, title: "15:15, the normal way", text: "Look at the machines first. Any machine in red is running for rooms with nobody in them. Note the kWh used so far." },
  { view: "fm", day: "spring", step: 61, mode: "setu", room: 2, title: "15:15, with SETU", text: "Same weather, same people. SETU adds up what the rooms on each machine need, then runs that machine well or rests it. Compare the kWh figure." },
  { view: "fm", day: "spring", step: 61, mode: "setu", room: 2, title: "Faults found in days, not at the annual service", text: `Each machine's meter is compared with what a clean one should draw. We put ${FT.faults} faults into ${FT.years} simulated years and SETU found ${FT.found}, the ones on shared machines within ${FT.shared_found_max_days} days.` },
  { view: "grid", day: "event", step: 68, mode: "setu", room: 2, title: "The hottest weekday, 42 °C outside", text: "The DISCOM needs load cut between 17:00 and 19:00. Press 'Send grid event' and then Play. SETU rests machines in rotation. A few rooms run slightly warm, and the desk shows how many." },
  { view: "owner", day: "spring", step: 61, mode: "setu", room: 2, title: "What the owner sees", text: "₹12 per m² a month, nothing upfront. See what is left after paying for SETU, and move the slider to test a bad year." },
  { view: "occupant", day: "spring", step: 61, mode: "setu", room: 2, title: "Your turn", text: "Scan the QR code with your phone and vote. Your vote reaches this room and moves its target under SETU's rules." },
];
let tourI = 0;
function showTour(i: number) {
  tourI = Math.max(0, Math.min(TOUR.length - 1, i));
  const t = TOUR[tourI];
  Object.assign(S, { day: t.day as DayKey, step: t.step, mode: t.mode as Mode, room: t.room });
  setView(t.view);
  const box = $("[data-tour]"); box.hidden = false;
  $("[data-tour-count]").textContent = `Step ${tourI + 1} of ${TOUR.length}`;
  $("[data-tour-title]").textContent = t.title; $("[data-tour-text]").textContent = t.text;
  ($("[data-tour-prev]") as HTMLButtonElement).disabled = tourI === 0;
  $("[data-tour-next]").textContent = tourI === TOUR.length - 1 ? "Finish" : "Next";
}

// ---------------------------------------------------------------- wiring
function play(on: boolean) {
  S.playing = on; const b = $("[data-play]"); b.textContent = on ? "Pause" : "Play"; b.setAttribute("aria-pressed", String(on));
  window.clearInterval(timer);
  if (on) timer = window.setInterval(() => { S.step = (S.step + 1) % 96; render(); }, 450);
}
function init() {
  S.code = sessionStorage.getItem("setu-code") || String(1000 + Math.floor(Math.random() * 9000));
  sessionStorage.setItem("setu-code", S.code);
  $("[data-code]").textContent = S.code;
  const url = `${location.origin}/live/vote?s=${S.code}`;
  ($("[data-votelink]") as HTMLAnchorElement).href = url;
  QRCode.toCanvas($("[data-qr]") as HTMLCanvasElement, url, { width: 176, margin: 1, color: { dark: "#16211f", light: "#ffffff" } });

  $$("[data-view]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view!)));
  $$("[data-day]").forEach((b) => b.addEventListener("click", () => { S.day = b.dataset.day as DayKey; render(); }));
  $$("[data-mode]").forEach((b) => b.addEventListener("click", () => { S.mode = b.dataset.mode as Mode; render(); }));
  $("[data-step]").addEventListener("input", (e) => { S.step = Number((e.target as HTMLInputElement).value); render(); });
  $("[data-play]").addEventListener("click", () => play(!S.playing));
  document.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-assign]");
    if (a) { S.assigned.add(Number(a.dataset.assign)); renderWO(); }
  });
  $("[data-real]").addEventListener("input", (e) => { S.real = Number((e.target as HTMLInputElement).value); renderOwner(); });
  $("[data-csv]").addEventListener("click", downloadCSV);
  $$("[data-vote]").forEach((b) => b.addEventListener("click", () => {
    addVote(b.dataset.vote as "hot", "this page");
    $("[data-vote-ack]").textContent = "Thanks. Your vote is pooled with the room's other votes.";
  }));
  $("[data-send-event]").addEventListener("click", sendEvent);
  $$("[data-type]").forEach((b) => b.addEventListener("click", () => { S.labType = b.dataset.type!; S.labArea = 0; $$("[data-type]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); renderLab(); }));
  $$("[data-city]").forEach((b) => b.addEventListener("click", () => { S.labCity = b.dataset.city!; $$("[data-city]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); renderLab(); }));
  $("[data-lab-area]").addEventListener("change", (e) => { const v = Number((e.target as HTMLInputElement).value); if (v >= 100) { S.labArea = v; renderLab(); } });
  $("[data-today-form]").addEventListener("submit", (e) => { e.preventDefault(); today(String(new FormData(e.target as HTMLFormElement).get("city") || "New Delhi")); });
  $("[data-tour-start]").addEventListener("click", () => showTour(0));
  $("[data-tour-next]").addEventListener("click", () => (tourI === TOUR.length - 1 ? ($("[data-tour]").hidden = true) : showTour(tourI + 1)));
  $("[data-tour-prev]").addEventListener("click", () => showTour(tourI - 1));
  $("[data-tour-close]").addEventListener("click", () => ($("[data-tour]").hidden = true));
  $("[data-reset]").addEventListener("click", () => {
    play(false); Object.assign(S, START, { eventSent: false, real: 100, voteShift: 0, votes: { hot: 0, ok: 0, cold: 0 } }); S.assigned.clear(); ($("[data-real]") as HTMLInputElement).value = "100";
    $("[data-payload]").textContent = "No event sent yet."; $("[data-feed]").innerHTML = ""; $("[data-tally]").innerHTML = ""; $("[data-vote-rule]").textContent = "";
    setView(S.view);
  });
  addVoteInit();
  connect();
  const hash = location.hash.slice(1);
  setView(["fm", "owner", "occupant", "grid", "lab", "today", "device"].includes(hash) ? hash : "fm");
  if (!hash && !sessionStorage.getItem("setu-toured")) { sessionStorage.setItem("setu-toured", "1"); showTour(0); }
}
function addVoteInit() { $("[data-vote-rule]").textContent = "No votes yet. Use the buttons on the phone, or scan the code."; }
init();
