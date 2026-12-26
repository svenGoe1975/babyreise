// Kleiner Server für die Reiseplanung: liefert die Seite aus und speichert die Bewertungen in Postgres.
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PORT = process.env.PORT || 3000;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".jpg": "image/jpeg", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };

// ---------- Speicher: Postgres, sonst Datei (Fallback, z. B. lokal)
let db = null;
const FILE = path.join(ROOT, "data.json");
let mem = {};
try { mem = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}

async function initDb() {
  if (!process.env.DATABASE_URL) { console.log("Kein DATABASE_URL – speichere in data.json"); return; }
  const { Pool } = require("pg");
  const url = process.env.DATABASE_URL;
  db = new Pool({ connectionString: url, ssl: /render\.com|sslmode=require/.test(url) ? { rejectUnauthorized: false } : false });
  await db.query("CREATE TABLE IF NOT EXISTS wahl (id text PRIMARY KEY, data jsonb NOT NULL, updated timestamptz NOT NULL DEFAULT now())");
  console.log("Postgres verbunden");
}
async function getAll() {
  if (db) { const r = await db.query("SELECT id, data, updated FROM wahl"); const o = {}; r.rows.forEach(x => o[x.id] = { data: x.data, updated: x.updated }); return o; }
  return mem;
}
async function put(id, data) {
  if (db) { await db.query("INSERT INTO wahl (id, data, updated) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated = now()", [id, data]); return; }
  mem[id] = { data, updated: new Date().toISOString() };
  fs.writeFile(FILE, JSON.stringify(mem), () => {});
}
async function state() {
  const all = await getAll();
  const people = (all.people && all.people.data && all.people.data.list) || ["Sven", "Viv"];
  const votes = {};
  Object.keys(all).forEach(k => { if (k.startsWith("p:")) votes[k.slice(2)] = all[k].data; });
  return { people, votes, t: new Date().toISOString() };
}

// ---------- HTTP
function send(res, code, body, type, extra) {
  res.writeHead(code, Object.assign({ "Content-Type": type || "application/json; charset=utf-8", "Cache-Control": "no-store" }, extra || {}));
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((ok, fail) => { let s = ""; req.on("data", c => { s += c; if (s.length > 2e6) { fail(new Error("zu groß")); req.destroy(); } }); req.on("end", () => { try { ok(JSON.parse(s || "{}")); } catch (e) { fail(e); } }); });
}
const okName = n => typeof n === "string" && n.length > 0 && n.length <= 40;

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://x");
    const p = decodeURIComponent(u.pathname);
    if (p === "/api/state" && req.method === "GET") return send(res, 200, await state());
    if (p === "/api/export" && req.method === "GET") return send(res, 200, JSON.stringify(await state(), null, 1), "application/json; charset=utf-8", { "Content-Disposition": "attachment; filename=\"reise-auswahl-" + new Date().toISOString().slice(0, 10) + ".json\"" });
    if (p.startsWith("/api/person/") && req.method === "PUT") {
      const name = p.slice(12); if (!okName(name)) return send(res, 400, { error: "Name" });
      const body = await readBody(req); await put("p:" + name, body); return send(res, 200, { ok: true });
    }
    if (p === "/api/people" && req.method === "PUT") {
      const body = await readBody(req); const list = (body.list || []).filter(okName).slice(0, 4);
      if (!list.length) return send(res, 400, { error: "Liste" });
      await put("people", { list }); return send(res, 200, { ok: true, list });
    }
    if (p === "/api/import" && req.method === "POST") { // Sicherung wieder einspielen
      const body = await readBody(req);
      if (body.people) await put("people", { list: body.people.filter(okName) });
      for (const [n, v] of Object.entries(body.votes || {})) if (okName(n)) await put("p:" + n, v);
      return send(res, 200, { ok: true });
    }
    if (p === "/api/hotels" && req.method === "GET") { const all = await getAll(); return send(res, 200, (all.hotels && all.hotels.data) || { hidden: [] }); }
    if (p === "/api/hotels" && req.method === "PUT") {
      const body = await readBody(req); const hidden = (body.hidden || []).filter(x => typeof x === "string" && x.length <= 120).slice(0, 300);
      await put("hotels", { hidden }); return send(res, 200, { ok: true, hidden });
    }
    if (p.startsWith("/api/")) return send(res, 404, { error: "unbekannt" });
    // statische Dateien
    let f = p === "/" ? "/index.html" : p;
    const full = path.normalize(path.join(ROOT, f));
    if (!full.startsWith(ROOT) || /server\.js|package|data\.json|node_modules|\.git/.test(full)) return send(res, 404, "Nicht gefunden", "text/plain");
    fs.readFile(full, (err, buf) => {
      if (err) return send(res, 404, "Nicht gefunden", "text/plain");
      send(res, 200, buf, TYPES[path.extname(full)] || "application/octet-stream", { "Cache-Control": /\.(jpg|png)$/.test(full) ? "public, max-age=86400" : "no-cache" });
    });
  } catch (e) { console.error(e); send(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, () => console.log("läuft auf Port " + PORT));

initDb().catch(e => { console.error("DB-Fehler, nutze Datei:", e.message); db = null; });
