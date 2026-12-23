// Receives building-assessment requests from /contact.
// Each request is written to the Vercel function log (Project > Logs) until an email or CRM hook is added.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const clean = (v, n = 200) => String(v ?? "").slice(0, n).trim();
  const lead = {
    at: new Date().toISOString(),
    name: clean(b.name), org: clean(b.org), type: clean(b.type, 60), city: clean(b.city, 80),
    area: clean(b.area, 12), bill: clean(b.bill, 14), email: clean(b.email, 120), phone: clean(b.phone, 30),
    consent: b.consent === "yes" ? "privacy notice of 2026-12-23" : "",
  };
  if (!lead.name || !lead.org || !lead.type || !lead.city || !lead.consent || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.email)) {
    return res.status(400).json({ ok: false, error: "missing fields" });
  }
  console.log("SETU_LEAD", JSON.stringify(lead));
  return res.status(200).json({ ok: true });
}
