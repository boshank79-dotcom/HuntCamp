// Hunt Board — Cloudflare Worker (single file).
// Needs: a D1 binding named DB, and two secrets: USER_PIN and ADMIN_PIN.

const HTML = __HTML__;
const DEFAULT_MAP_B64 = "__MAP_B64__";
const ICONS = { "/icon-180.png": "__ICON180__", "/icon-192.png": "__ICON192__", "/icon-512.png": "__ICON512__" };
const SEED = __SEED__;

const MANIFEST = JSON.stringify({
  name: "Hunt Board", short_name: "Hunt Board", start_url: "/", display: "standalone",
  background_color: "#1f3a22", theme_color: "#1f3a22",
  icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png" }]
});

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS stands (id TEXT PRIMARY KEY, name TEXT NOT NULL, num INTEGER, type TEXT, x REAL, y REAL)",
  "CREATE TABLE IF NOT EXISTS hunters (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS checkins (stand_id TEXT PRIMARY KEY, hunter_id TEXT, hunter TEXT, guest INTEGER DEFAULT 0, host_id TEXT, host TEXT, at INTEGER)",
  "CREATE TABLE IF NOT EXISTS harvests (id TEXT PRIMARY KEY, hunter_id TEXT, hunter TEXT, guest INTEGER DEFAULT 0, stand_id TEXT, stand TEXT, species TEXT, weight REAL, points_l INTEGER, points_r INTEGER, notes TEXT, at INTEGER, created_at INTEGER, has_photo INTEGER DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, type TEXT, data BLOB)",
  "CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, hunter TEXT, stand TEXT, at INTEGER)",
  "CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)",
  "CREATE TABLE IF NOT EXISTS fails (ip TEXT, at INTEGER)"
];

let ready = false;
async function init(env) {
  if (ready) return;
  await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
  const seeded = await env.DB.prepare("SELECT v FROM settings WHERE k='seeded'").first();
  if (!seeded) {
    const st = [];
    for (const s of SEED.stands) st.push(env.DB.prepare("INSERT OR IGNORE INTO stands (id,name,num,type,x,y) VALUES (?,?,?,?,?,?)").bind(s.id, s.name, s.num, s.type, s.x, s.y));
    for (const h of SEED.hunters) st.push(env.DB.prepare("INSERT OR IGNORE INTO hunters (id,name) VALUES (?,?)").bind(h.id, h.name));
    st.push(env.DB.prepare("INSERT OR REPLACE INTO settings (k,v) VALUES ('seeded','1')"));
    await env.DB.batch(st);
  }
  ready = true;
}

/* ---------- helpers ---------- */
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const b64ToBytes = b64 => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const dataUrl = d => { const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(d || "")); return m ? { type: m[1], bytes: b64ToBytes(m[2]) } : null; };
const safeEq = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };

async function userPin(env) {
  const r = await env.DB.prepare("SELECT v FROM settings WHERE k='user_pin'").first();
  return (r && r.v) || env.USER_PIN || "";
}
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, c => ({ "+": "-", "/": "_", "=": "" }[c]));
}
// The signing key includes the PIN for that role, so changing a PIN signs those phones out.
const roleKey = async (env, role) => "hb1|" + role + "|" + (role === "admin" ? env.ADMIN_PIN : await userPin(env)) + "|" + (env.ADMIN_PIN || "");
async function makeCookie(env, role) {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 180;
  const body = role + "." + exp;
  return "hb=" + body + "." + (await hmac(await roleKey(env, role), body)) + "; Path=/; Max-Age=15552000; HttpOnly; Secure; SameSite=Lax";
}
async function getRole(req, env) {
  const m = /(?:^|;\s*)hb=([^;]+)/.exec(req.headers.get("cookie") || "");
  if (!m) return null;
  const [role, exp, sig] = m[1].split(".");
  if (!["user", "admin"].includes(role) || !(+exp > Date.now())) return null;
  return safeEq(sig, await hmac(await roleKey(env, role), role + "." + exp)) ? role : null;
}

async function state(env, role) {
  const [stands, hunters, checkins, harvests, log, map] = await env.DB.batch([
    env.DB.prepare("SELECT id,name,num,type,x,y FROM stands"),
    env.DB.prepare("SELECT id,name FROM hunters"),
    env.DB.prepare("SELECT stand_id AS standId, hunter_id AS hunterId, hunter, guest, host_id AS hostId, host, at FROM checkins"),
    env.DB.prepare("SELECT id, hunter, guest, stand, species, weight, points_l AS pointsL, points_r AS pointsR, notes, at, has_photo AS photo FROM harvests ORDER BY at DESC LIMIT 1000"),
    env.DB.prepare("SELECT type, hunter, stand, at FROM log ORDER BY id DESC LIMIT 150"),
    env.DB.prepare("SELECT v FROM settings WHERE k='map_v'")
  ]);
  return {
    role, stands: stands.results, hunters: hunters.results,
    checkins: checkins.results.map(c => ({ ...c, guest: !!c.guest })),
    harvests: harvests.results.map(h => ({ ...h, photo: !!h.photo })),
    log: log.results, mapV: (map.results[0] && map.results[0].v) || "0"
  };
}
const logStmt = (env, type, hunter, stand) => env.DB.prepare("INSERT INTO log (type,hunter,stand,at) VALUES (?,?,?,?)").bind(type, hunter || "", stand || "", Date.now());
const whoLabel = c => c.guest ? (c.hunter && c.hunter !== "Guest" ? c.hunter + " (guest)" : "Guest" + (c.host ? " of " + c.host : "")) : c.hunter;

/* ---------- worker ---------- */
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    const method = req.method;

    if (p === "/" || p === "/index.html") return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    if (p === "/manifest.webmanifest") return new Response(MANIFEST, { headers: { "content-type": "application/manifest+json" } });
    if (ICONS[p]) return new Response(b64ToBytes(ICONS[p]), { headers: { "content-type": "image/png", "cache-control": "public, max-age=604800" } });

    if (!env.DB) return new Response("Setup needed: add a D1 binding named DB to this Worker.", { status: 500 });
    if (!env.USER_PIN || !env.ADMIN_PIN) return new Response("Setup needed: add USER_PIN and ADMIN_PIN secrets to this Worker.", { status: 500 });
    await init(env);

    if (p === "/map.jpg") {
      const role = await getRole(req, env);
      if (!role) return new Response("Sign in first", { status: 401 });
      const m = await env.DB.prepare("SELECT type, data FROM photos WHERE id='__map'").first();
      if (m) return new Response(new Uint8Array(m.data), { headers: { "content-type": m.type, "cache-control": "private, max-age=86400" } });
      return new Response(b64ToBytes(DEFAULT_MAP_B64), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" } });
    }

    if (!p.startsWith("/api/")) return new Response("Not found", { status: 404 });
    const route = p.slice(5);

    if (route === "login" && method === "POST") {
      const ip = req.headers.get("cf-connecting-ip") || "unknown";
      const since = Date.now() - 15 * 60 * 1000;
      const f = await env.DB.prepare("SELECT COUNT(*) AS n FROM fails WHERE ip=? AND at>?").bind(ip, since).first();
      if (f && f.n >= 8) return bad("Too many wrong PINs. Wait 15 minutes and try again.", 429);
      const { pin } = await req.json().catch(() => ({}));
      const given = str(pin, 40);
      let role = null;
      if (given && safeEq(given, env.ADMIN_PIN)) role = "admin";
      else if (given && safeEq(given, await userPin(env))) role = "user";
      if (!role) {
        await env.DB.batch([env.DB.prepare("INSERT INTO fails (ip,at) VALUES (?,?)").bind(ip, Date.now()), env.DB.prepare("DELETE FROM fails WHERE at<?").bind(since)]);
        return bad("Wrong PIN", 401);
      }
      return json({ role }, 200, { "set-cookie": await makeCookie(env, role) });
    }
    if (route === "logout") return json({ ok: true }, 200, { "set-cookie": "hb=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" });

    const role = await getRole(req, env);
    if (!role) return bad("Sign in", 401);
    const isAdmin = role === "admin";
    const done = async () => json({ state: await state(env, role) });
    const body = method === "POST" ? await req.json().catch(() => ({})) : {};

    try {
      if (route === "state" && method === "GET") return done();

      if (route.startsWith("photo/") && method === "GET") {
        const r = await env.DB.prepare("SELECT type, data FROM photos WHERE id=?").bind(decodeURIComponent(route.slice(6))).first();
        if (!r) return new Response("Not found", { status: 404 });
        return new Response(new Uint8Array(r.data), { headers: { "content-type": r.type, "cache-control": "private, max-age=604800" } });
      }

      if (route === "pin-in" && method === "POST") {
        const standId = str(body.standId, 60), hunterId = str(body.hunterId, 60);
        const [stand, hunter] = await Promise.all([
          env.DB.prepare("SELECT name FROM stands WHERE id=?").bind(standId).first(),
          env.DB.prepare("SELECT name FROM hunters WHERE id=?").bind(hunterId).first()]);
        if (!stand || !hunter) return bad("That stand or hunter no longer exists — pull down to refresh");
        const cur = await env.DB.prepare("SELECT hunter_id, hunter, guest, host FROM checkins WHERE stand_id=?").bind(standId).first();
        if (cur && !(cur.hunter_id === hunterId && !cur.guest)) return bad(whoLabel({ ...cur, guest: !!cur.guest }) + " is already in that stand", 409);
        if (cur) return done();
        const prev = await env.DB.prepare("SELECT c.stand_id, s.name FROM checkins c LEFT JOIN stands s ON s.id=c.stand_id WHERE c.hunter_id=? AND c.guest=0 AND c.stand_id<>?").bind(hunterId, standId).all();
        const ops = [];
        for (const r of prev.results) { ops.push(env.DB.prepare("DELETE FROM checkins WHERE stand_id=?").bind(r.stand_id)); ops.push(logStmt(env, "out", hunter.name, r.name)); }
        ops.push(env.DB.prepare("INSERT INTO checkins (stand_id,hunter_id,hunter,guest,at) VALUES (?,?,?,0,?) ON CONFLICT(stand_id) DO NOTHING").bind(standId, hunterId, hunter.name, Date.now()));
        ops.push(logStmt(env, "in", hunter.name, stand.name));
        await env.DB.batch(ops);
        return done();
      }

      if (route === "guest" && method === "POST") {
        const standId = str(body.standId, 60);
        const stand = await env.DB.prepare("SELECT name FROM stands WHERE id=?").bind(standId).first();
        if (!stand) return bad("That stand no longer exists");
        const host = body.hostId ? await env.DB.prepare("SELECT id,name FROM hunters WHERE id=?").bind(str(body.hostId, 60)).first() : null;
        const c = { hunter: str(body.name, 40) || "Guest", guest: true, host: host ? host.name : "" };
        const r = await env.DB.prepare("INSERT INTO checkins (stand_id,hunter_id,hunter,guest,host_id,host,at) VALUES (?,?,?,1,?,?,?) ON CONFLICT(stand_id) DO NOTHING")
          .bind(standId, "", c.hunter, host ? host.id : "", c.host, Date.now()).run();
        if (!r.meta.changes) return bad("Someone is already in that stand", 409);
        await logStmt(env, "in", whoLabel(c), stand.name).run();
        return done();
      }

      if (route === "pin-out" && method === "POST") {
        const standId = str(body.standId, 60);
        const c = await env.DB.prepare("SELECT c.hunter, c.guest, c.host, s.name FROM checkins c LEFT JOIN stands s ON s.id=c.stand_id WHERE c.stand_id=?").bind(standId).first();
        if (c) await env.DB.batch([env.DB.prepare("DELETE FROM checkins WHERE stand_id=?").bind(standId), logStmt(env, "out", whoLabel({ ...c, guest: !!c.guest }), c.name)]);
        return done();
      }

      if (route === "harvest" && method === "POST") {
        const species = ["Buck", "Doe", "Pig"].includes(body.species) ? body.species : null;
        if (!species) return bad("Choose Buck, Doe or Pig");
        const stand = await env.DB.prepare("SELECT id,name FROM stands WHERE id=?").bind(str(body.standId, 60)).first();
        if (!stand) return bad("Choose the stand");
        let hunterName, hunterId = "";
        if (body.guest) { const g = str(body.guestName, 40); hunterName = g ? g + " (guest)" : "Guest"; }
        else { const h = await env.DB.prepare("SELECT id,name FROM hunters WHERE id=?").bind(str(body.hunterId, 60)).first(); if (!h) return bad("Choose the hunter"); hunterName = h.name; hunterId = h.id; }
        const weight = species === "Pig" ? null : num(body.weight, 1, 2000);
        if (species !== "Pig" && weight == null) return bad("Enter the weight");
        const pl = species === "Buck" ? num(body.pointsL, 0, 40) : null, pr = species === "Buck" ? num(body.pointsR, 0, 40) : null;
        if (species === "Buck" && (pl == null || pr == null)) return bad("Enter the points on both sides");
        const id = uid();
        const ops = [];
        let hasPhoto = 0;
        if (body.photo) {
          const img = dataUrl(body.photo);
          if (!img) return bad("That photo format isn’t supported");
          if (img.bytes.length > 1800000) return bad("That photo is too large");
          ops.push(env.DB.prepare("INSERT INTO photos (id,type,data) VALUES (?,?,?)").bind(id, img.type, img.bytes.buffer));
          hasPhoto = 1;
        }
        const at = num(body.at, 0, Date.now() + 86400000) || Date.now();
        ops.push(env.DB.prepare("INSERT INTO harvests (id,hunter_id,hunter,guest,stand_id,stand,species,weight,points_l,points_r,notes,at,created_at,has_photo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id, hunterId, hunterName, body.guest ? 1 : 0, stand.id, stand.name, species, weight, pl, pr, str(body.notes, 400), at, Date.now(), hasPhoto));
        ops.push(logStmt(env, "harvest", hunterName, stand.name));
        if (body.pinOut) {
          const c = await env.DB.prepare("SELECT c.hunter, c.guest, c.host, s.name FROM checkins c LEFT JOIN stands s ON s.id=c.stand_id WHERE c.stand_id=?").bind(str(body.pinOut, 60)).first();
          if (c) { ops.push(env.DB.prepare("DELETE FROM checkins WHERE stand_id=?").bind(str(body.pinOut, 60))); ops.push(logStmt(env, "out", whoLabel({ ...c, guest: !!c.guest }), c.name)); }
        }
        await env.DB.batch(ops);
        return done();
      }

      /* ---------- admin only ---------- */
      if (!isAdmin) return bad("Admin PIN required", 403);

      if (route.startsWith("harvest/") && method === "DELETE") {
        const id = decodeURIComponent(route.slice(8));
        await env.DB.batch([env.DB.prepare("DELETE FROM harvests WHERE id=?").bind(id), env.DB.prepare("DELETE FROM photos WHERE id=?").bind(id)]);
        return done();
      }
      if (route === "hunters" && method === "POST") {
        const name = str(body.name, 40);
        if (!name) return bad("Enter a name");
        await env.DB.prepare("INSERT INTO hunters (id,name) VALUES (?,?)").bind(uid(), name).run();
        return done();
      }
      if (route.startsWith("hunters/") && method === "DELETE") {
        await env.DB.prepare("DELETE FROM hunters WHERE id=?").bind(decodeURIComponent(route.slice(8))).run();
        return done();
      }
      if (route === "stands" && method === "POST") {
        const name = str(body.name, 40), x = num(body.x, 0, 100), y = num(body.y, 0, 100);
        if (!name || x == null || y == null) return bad("Stand needs a name and a spot on the map");
        const id = str(body.id, 60) || uid();
        await env.DB.prepare("INSERT INTO stands (id,name,num,type,x,y) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,num=excluded.num,type=excluded.type,x=excluded.x,y=excluded.y")
          .bind(id, name, num(body.num, -9999, 9999), str(body.type, 30), x, y).run();
        return done();
      }
      if (route.startsWith("stands/") && method === "DELETE") {
        const id = decodeURIComponent(route.slice(7));
        await env.DB.batch([env.DB.prepare("DELETE FROM stands WHERE id=?").bind(id), env.DB.prepare("DELETE FROM checkins WHERE stand_id=?").bind(id)]);
        return done();
      }
      if (route === "map" && method === "POST") {
        const img = dataUrl(body.image);
        if (!img) return bad("That image format isn’t supported");
        if (img.bytes.length > 1900000) return bad("That map image is too large");
        await env.DB.batch([
          env.DB.prepare("INSERT OR REPLACE INTO photos (id,type,data) VALUES ('__map',?,?)").bind(img.type, img.bytes.buffer),
          env.DB.prepare("INSERT OR REPLACE INTO settings (k,v) VALUES ('map_v',?)").bind(String(Date.now()))]);
        return done();
      }
      if (route === "map" && method === "DELETE") {
        await env.DB.batch([env.DB.prepare("DELETE FROM photos WHERE id='__map'"), env.DB.prepare("INSERT OR REPLACE INTO settings (k,v) VALUES ('map_v',?)").bind(String(Date.now()))]);
        return done();
      }
      if (route === "clear-all" && method === "POST") {
        const all = await env.DB.prepare("SELECT c.hunter, c.guest, c.host, s.name FROM checkins c LEFT JOIN stands s ON s.id=c.stand_id").all();
        const ops = all.results.map(c => logStmt(env, "out", whoLabel({ ...c, guest: !!c.guest }), c.name));
        ops.push(env.DB.prepare("DELETE FROM checkins"));
        await env.DB.batch(ops);
        return done();
      }
      if (route === "user-pin" && method === "POST") {
        const pin = str(body.pin, 20);
        if (!/^\d{4,12}$/.test(pin)) return bad("Use 4 to 12 digits");
        if (pin === env.ADMIN_PIN) return bad("The club PIN can’t be the same as the admin PIN");
        await env.DB.prepare("INSERT OR REPLACE INTO settings (k,v) VALUES ('user_pin',?)").bind(pin).run();
        return done();
      }
      return bad("Not found", 404);
    } catch (e) {
      console.error(e);
      return bad("Server error — try again", 500);
    }
  }
};
