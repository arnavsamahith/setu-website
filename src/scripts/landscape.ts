// Drives the connected landscape from one time value. Building load comes from the SETU model's
// grid-event day (reference office, New Delhi, 23 May, real weather).
import profile from "../data/dr_event_day_profile.json";
import matrix from "../data/matrix_4x4.json";

type Row = Record<string, number | string | null>;
const P = profile as Row[];
export const series = {
  normal: P.map((r) => Number(r["baseline"])),
  setu: P.map((r) => Number(r["SETU"])),
  event: P.map((r) => Number(r["SETU + DR event"])),
};
const M = matrix as Row[];
const cell = (type: string, key: string) => Number(M.find((r) => r.archetype === type && r.city === "delhi")?.[key]);

export function at(arr: number[], h: number) {
  const x = (((h % 24) + 24) % 24) * 4;
  const i = Math.floor(x) % arr.length, j = (i + 1) % arr.length, f = x - Math.floor(x);
  return arr[i] * (1 - f) + arr[j] * f;
}
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, h: number) => { const t = clamp((h - a) / (b - a)); return t * t * (3 - 2 * t); };
export const fmtTime = (h: number) => {
  const m = Math.round((((h % 24) + 24) % 24) * 60) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
function hex(c: string) { const n = parseInt(c.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
function mix(a: string, b: string, t: number) {
  const A = hex(a), B = hex(b);
  return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(",")})`;
}
const SKY: [number, string, string][] = [
  [0, "#1b2e3b", "#2a4252"], [4.6, "#1e3341", "#36505f"], [5.8, "#56788f", "#e4c39b"],
  [7, "#8db7d2", "#e8ede4"], [12, "#86b4d5", "#eef2ec"], [16.6, "#8eb5ce", "#f1e8d3"],
  [18.3, "#7a8ca4", "#efbf8a"], [19.3, "#3b5469", "#8f8584"], [20.3, "#1e3341", "#33485a"], [24, "#1b2e3b", "#2a4252"],
];
function skyAt(h: number) {
  for (let i = 0; i < SKY.length - 1; i++) {
    const [a, at1, ab1] = SKY[i], [b, at2, ab2] = SKY[i + 1];
    if (h >= a && h <= b) { const t = (h - a) / (b - a); return [mix(at1, at2, t), mix(ab1, ab2, t)]; }
  }
  return [SKY[0][1], SKY[0][2]];
}
export function tariffAt(h: number): { state: "normal" | "solar" | "peak"; label: string } {
  if (h >= 17 && h < 21) return { state: "peak", label: "Evening peak, 20% dearer" };
  if (h >= 9 && h < 17) return { state: "solar", label: "Solar hours, cheaper power" };
  return { state: "normal", label: "Normal tariff" };
}
function hash(i: number) { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); }

type Callout = { from: number; to: number; x: number; y: number; dx: number; dy: number; title: string; sub: string; kind?: "warn" | "grid" };
export const CALLOUTS: Callout[] = [
  { from: 4.4, to: 8.2, x: 1564, y: 430, dx: -200, dy: -110, title: "Night flushing", sub: "Cool outdoor air, no AC" },
  { from: 8.2, to: 9.2, x: 1500, y: 330, dx: -190, dy: -90, title: "Cooling starts 08:20", sub: "40 minutes is enough today" },
  { from: 9.5, to: 10.9, x: 1333, y: 384, dx: -190, dy: -120, title: "Hostel tank filling", sub: "Pumps and heaters on solar" },
  { from: 10.9, to: 13.3, x: 1480, y: 430, dx: -250, dy: -150, title: "Open office machine", sub: "Efficient load, rooms in band" },
  { from: 13.3, to: 14.8, x: 1540, y: 455, dx: -250, dy: -150, title: "Meeting room empty", sub: "Lights off, 2 °C setback" },
  { from: 14.8, to: 16.3, x: 1503, y: 300, dx: -260, dy: -130, title: "Outdoor unit 2: +18% power", sub: "Work order: ₹4,100 a month", kind: "warn" },
  { from: 16.3, to: 17.0, x: 902, y: 470, dx: -30, dy: -170, title: "The grid asks for help", sub: "Machines get ready to take turns", kind: "grid" },
  { from: 17.0, to: 19.0, x: 1500, y: 380, dx: -250, dy: -140, title: "Grid event running", sub: "Machines rest in turn, 15 minutes each", kind: "grid" },
  { from: 19.3, to: 21.5, x: 1500, y: 450, dx: -240, dy: -150, title: "Everyone has gone", sub: "ACs, lights and plugs off" },
  { from: 21.5, to: 24, x: 1368, y: 470, dx: -230, dy: -160, title: "Hostel at night", sub: "AC only in rooms with someone in" },
];

export interface SceneController { set(h: number): void; get(): number; el: HTMLElement; }

export function mountScene(root: HTMLElement): SceneController {
  const svg = root.querySelector("svg.art") as SVGSVGElement;
  const q = <T extends Element>(s: string) => root.querySelector(s) as T;
  const skyTop = q<SVGStopElement>("[data-sky-top]"), skyBottom = q<SVGStopElement>("[data-sky-bottom]");
  const sun = q<SVGCircleElement>("[data-sun]"), moon = q<SVGCircleElement>("[data-moon]");
  const stars = q<SVGGElement>("[data-stars]"), night = q<SVGRectElement>("[data-night]");
  const flush = q<SVGGElement>("[data-flush]"), signal = q<SVGGElement>("[data-signal]");
  const tank = q<SVGRectElement>("[data-tank]"), lamp = q<SVGCircleElement>("[data-lamp]");
  const lits = Array.from(root.querySelectorAll<SVGRectElement>("[data-lights] .lit"));
  const rotors = Array.from(root.querySelectorAll<SVGGElement>("[data-rotor]"));
  const clock = q<HTMLElement>("[data-clock]"), kw = q<HTMLElement>("[data-kw]");
  const tariff = q<HTMLElement>("[data-tariff]"), tariffLabel = q<HTMLElement>("[data-tariff-label]");
  const spark = q<SVGSVGElement>("[data-spark]"), tip = q<HTMLElement>("[data-tip]");
  const labels = q<HTMLElement>("[data-labels]");
  const calloutLayer = q<SVGGElement>("[data-callouts]"), pulseLayer = q<SVGGElement>("[data-pulses]");
  const NS = "http://www.w3.org/2000/svg";
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- spark chart ----
  const W = 240, H = 40, MAX = 480;
  const line = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${((i / (arr.length - 1)) * W).toFixed(1)} ${(H - (v / MAX) * H).toFixed(1)}`).join(" ");
  spark.innerHTML = `
    <rect x="${(17 / 24) * W}" y="0" width="${(4 / 24) * W}" height="${H}" fill="rgb(var(--sun) / 0.18)"/>
    <path d="${line(series.normal)}" fill="none" stroke="rgb(var(--ink) / 0.4)" stroke-width="1.5" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
    <path d="${line(series.event)}" fill="none" stroke="rgb(var(--leaf))" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <line data-mark x1="0" x2="0" y1="0" y2="${H}" stroke="rgb(var(--ink))" stroke-width="1" vector-effect="non-scaling-stroke"/>
    <circle data-dot r="3" fill="rgb(var(--leaf))"/>`;
  const mark = spark.querySelector("[data-mark]") as SVGLineElement, dot = spark.querySelector("[data-dot]") as SVGCircleElement;

  // ---- pulses ----
  const wires = Array.from(root.querySelectorAll<SVGPathElement>("path.wire"));
  const names = ["wind", "solar", "school", "bank", "hostel", "office"];
  const tracks = wires.map((p, k) => {
    const len = p.getTotalLength();
    const pts: [number, number][] = [];
    const N = Math.ceil(len / 6);
    for (let i = 0; i <= N; i++) { const pt = p.getPointAtLength((i / N) * len); pts.push([pt.x, pt.y]); }
    const max = k < 2 ? 7 : 6;
    const dots = Array.from({ length: max }, (_, i) => {
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("r", k < 2 ? "3.6" : "3");
      c.setAttribute("class", k < 2 ? "pulse" : "pulse-grid");
      c.style.opacity = "0";
      pulseLayer.appendChild(c);
      return { c, phase: i / max };
    });
    return { name: names[k], len, pts, dots, count: 0, speed: 60 };
  });

  let hour = Number(root.dataset.start ?? 11);
  let currentCallout = -1;

  function flows(h: number) {
    const sunUp = clamp(Math.sin(((h - 6) / 13) * Math.PI));
    const off = at(series.event, h);
    const occ = (a: number, b: number) => (h >= a && h < b ? 1 : 0);
    const hostelLoad = h >= 18.5 || h < 1 ? 0.9 : h < 6 ? 0.5 : h < 9 ? 0.7 : 0.35;
    return {
      wind: 0.55 + 0.25 * Math.sin(h / 3.2) + (h > 18 || h < 6 ? 0.2 : 0),
      solar: sunUp,
      school: occ(8, 14) * 0.6,
      bank: occ(9.5, 18.5) * 0.45 + 0.08,
      hostel: hostelLoad,
      office: clamp(off / 380),
    };
  }

  function drawCallout(i: number) {
    if (i === currentCallout) return;
    currentCallout = i;
    calloutLayer.innerHTML = "";
    labels.innerHTML = "";
    if (i < 0) return;
    const c = CALLOUTS[i];
    const bx = clamp(c.x + c.dx + 200, 260, 1584), by = clamp(c.y + c.dy, 190, 700);
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", `callout ${c.kind ?? ""}`);
    g.innerHTML = `<line x1="${c.x}" y1="${c.y}" x2="${bx - 12}" y2="${by}"/><circle cx="${c.x}" cy="${c.y}" r="6"/>`;
    calloutLayer.appendChild(g);
    const el = document.createElement("div");
    el.className = `label ${c.kind ?? ""}`;
    el.style.left = `${(bx / 1600) * 100}%`;
    el.style.top = `${((by - 110) / 610) * 100}%`;
    el.innerHTML = `<strong>${c.title}</strong><span>${c.sub}</span>`;
    labels.appendChild(el);
  }

  function set(hIn: number) {
    const h = ((hIn % 24) + 24) % 24;
    hour = h;
    const [top, bottom] = skyAt(h);
    skyTop.setAttribute("stop-color", top);
    skyBottom.setAttribute("stop-color", bottom);
    const dark = h < 5 ? 0.55 : h < 7 ? 0.55 * (1 - smooth(5, 7, h)) : h < 17.8 ? 0 : h < 19.8 ? 0.55 * smooth(17.8, 19.8, h) : 0.55;
    night.setAttribute("opacity", dark.toFixed(3));
    stars.setAttribute("opacity", (dark / 0.55).toFixed(2));
    const t = (h - 6) / 13;
    const up = t > -0.05 && t < 1.05;
    sun.setAttribute("cx", String(120 + t * 1360));
    sun.setAttribute("cy", String(560 - Math.sin(clamp(t, 0, 1) * Math.PI) * 380));
    sun.setAttribute("opacity", up ? "1" : "0");
    const mt = ((h + 24 - 19) % 24) / 11;
    moon.setAttribute("cx", String(160 + mt * 1300));
    moon.setAttribute("cy", String(420 - Math.sin(clamp(mt) * Math.PI) * 240));
    moon.setAttribute("opacity", mt <= 1 ? String(clamp(dark / 0.4)) : "0");
    lamp.setAttribute("opacity", dark > 0.2 ? "1" : "0");

    // lights
    const glow = 0.3 + (dark / 0.55) * 0.7;
    for (const r of lits) {
      const b = r.dataset.b!, floor = Number(r.dataset.floor), col = Number(r.dataset.col), i = Number(r.dataset.i);
      let on = false;
      if (b === "office") {
        const arrive = 8.75 + floor * 0.06 + hash(i) * 0.3;
        const leave = 18.9 + hash(i + 7) * 0.5;
        on = h >= arrive && h < leave;
        if (floor === 3 && col >= 3 && h >= 13.3 && h < 14.8) on = false; // empty meeting room
      } else if (b === "hostel") {
        const p = h >= 18.5 && h < 23.5 ? 0.75 : h >= 5.5 && h < 8 ? 0.45 : h >= 23.5 || h < 1 ? 0.25 : 0.12;
        on = hash(i * 3.1 + Math.floor(h / 2)) < p;
      } else if (b === "school") on = h >= 8 && h < 14;
      else if (b === "bank") on = h >= 9.5 && h < 18.5;
      r.setAttribute("opacity", on ? glow.toFixed(2) : "0");
    }
    flush.setAttribute("opacity", h >= 4.4 && h < 8.2 ? "1" : "0");
    signal.setAttribute("opacity", h >= 16.3 && h < 19 ? "1" : "0");
    const fill = h < 9.5 ? 0.35 : h < 11 ? 0.35 + 0.65 * smooth(9.5, 11, h) : h < 19 ? 1 - 0.3 * smooth(11, 19, h) : 0.7 - 0.35 * smooth(19, 24, h);
    tank.style.transform = `scaleY(${fill.toFixed(3)})`;

    // HUD
    clock.textContent = fmtTime(h);
    const now = at(series.event, h);
    kw.textContent = `${Math.round(now)} kW`;
    const tf = tariffAt(h);
    tariff.dataset.state = tf.state;
    tariffLabel.textContent = tf.label;
    const x = (h / 24) * W;
    mark.setAttribute("x1", String(x)); mark.setAttribute("x2", String(x));
    dot.setAttribute("cx", String(x)); dot.setAttribute("cy", String(H - (now / MAX) * H));

    // pulses: target counts
    const f = flows(h) as Record<string, number>;
    for (const tr of tracks) {
      tr.count = Math.round(clamp(f[tr.name]) * tr.dots.length);
      tr.speed = tr.name === "wind" || tr.name === "solar" ? 70 : 90;
    }
    const ci = CALLOUTS.findIndex((c) => h >= c.from && h < c.to);
    drawCallout(ci);
    if (reduce) renderPulses(0);
  }

  function renderPulses(dt: number) {
    for (const tr of tracks) {
      tr.dots.forEach((d, i) => {
        d.phase = (((d.phase + (dt * tr.speed) / tr.len) % 1) + 1) % 1;
        const visible = i < tr.count;
        const p = tr.pts[Math.floor(d.phase * (tr.pts.length - 1))];
        d.c.setAttribute("cx", p[0].toFixed(1));
        d.c.setAttribute("cy", p[1].toFixed(1));
        d.c.style.opacity = visible ? String(Math.min(1, Math.sin(d.phase * Math.PI) * 3)) : "0";
      });
    }
  }

  // tooltips
  const office = { kwh: cell("office", "EPI_cut_pct"), bill: cell("office", "bill_cut_pct") };
  const TIPS: Record<string, () => string> = {
    office: () => `<strong>Office, 5,000 m²</strong><br>${Math.round(at(series.event, hour))} kW now with SETU, ${Math.round(at(series.normal, hour))} kW without. Over a year: ${office.kwh.toFixed(0)}% less electricity, bill down ${office.bill.toFixed(0)}%.`,
    hostel: () => `<strong>Hostel, 240 students</strong><br>Pumps, water heaters and fans are most of the bill. SETU saves ${cell("hostel", "EPI_cut_pct").toFixed(0)}% a year in Delhi.`,
    bank: () => `<strong>Bank branch, 400 m²</strong><br>${cell("bank", "EPI_cut_pct").toFixed(0)}% less electricity; comfortable hours up from ${cell("bank", "in_band_pct_base").toFixed(0)}% to ${cell("bank", "in_band_pct_setu").toFixed(0)}%.`,
    school: () => `<strong>School, fans only</strong><br>Healthy-air hours up from ${cell("school", "co2_safe_pct_base").toFixed(0)}% to ${cell("school", "co2_safe_pct_setu").toFixed(0)}%, electricity down ${cell("school", "EPI_cut_pct").toFixed(0)}%.`,
    substation: () => `<strong>Substation</strong><br>In the evening peak the utility can ask SETU buildings to shed load. Each building offers only what keeps its rooms comfortable.`,
  };
  let tipTimer = 0;
  root.querySelectorAll<SVGGElement>("[data-hit]").forEach((g) => {
    const show = () => {
      tip.innerHTML = TIPS[g.dataset.hit!]();
      tip.hidden = false;
      clearTimeout(tipTimer);
      tipTimer = window.setTimeout(() => (tip.hidden = true), 6000);
    };
    g.addEventListener("click", show);
    g.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter" || (e as KeyboardEvent).key === " ") { e.preventDefault(); show(); } });
  });

  // animation loop
  let visible = false, last = performance.now(), playing = root.dataset.mode === "auto" && !reduce;
  const HOURS_PER_SEC = 1 / 2.4;
  function frame(now: number) {
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now;
    if (visible) {
      if (playing) set(hour + dt * HOURS_PER_SEC);
      renderPulses(dt);
      const windSpeed = 4 + 3 * (1 - flows(hour).wind);
      for (const r of rotors) r.style.animationDuration = `${windSpeed.toFixed(1)}s`;
    }
    requestAnimationFrame(frame);
  }
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; last = performance.now(); }).observe(root);
  set(hour);
  renderPulses(0);
  if (!reduce) requestAnimationFrame(frame);

  const pp = root.querySelector<HTMLButtonElement>("[data-playpause]");
  if (pp) {
    const label = pp.querySelector("[data-pp-label]")!;
    const sync = () => { label.textContent = playing ? "Pause" : "Play"; pp.setAttribute("aria-pressed", String(!playing)); };
    if (reduce) pp.hidden = true;
    pp.addEventListener("click", () => { playing = !playing; sync(); });
    sync();
  }

  const api: SceneController = { set: (h) => { playing = false; set(h); if (reduce) renderPulses(0); }, get: () => hour, el: root };
  (root as HTMLElement & { setuScene?: SceneController }).setuScene = api;
  root.dispatchEvent(new CustomEvent("scene:ready"));
  return api;
}
