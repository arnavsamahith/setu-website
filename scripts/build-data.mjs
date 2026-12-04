// Converts the SETU model outputs in data-src/ into JSON the site imports.
// Every number on the site comes from these files, so they always match the model.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, copyFileSync } from "node:fs";
import { join, basename } from "node:path";

const SRC = "data-src";
const OUT = "src/data";
mkdirSync(OUT, { recursive: true });

function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  const keys = head.map((h, i) => h || (i === 0 ? "key" : `col${i}`));
  return body.map((r) =>
    Object.fromEntries(keys.map((k, i) => {
      const v = r[i];
      const n = Number(v);
      return [k, v === "" || v === undefined ? null : Number.isFinite(n) ? n : v];
    }))
  );
}

for (const f of readdirSync(SRC)) {
  const name = basename(f).replace(/\.(csv|json)$/, "");
  if (f.endsWith(".csv")) {
    writeFileSync(join(OUT, `${name}.json`), JSON.stringify(parseCSV(readFileSync(join(SRC, f), "utf8"))));
  } else if (f.endsWith(".json")) {
    copyFileSync(join(SRC, f), join(OUT, f));
  }
}
console.log("data: wrote", readdirSync(OUT).length, "files to", OUT);
