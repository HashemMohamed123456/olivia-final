require("dotenv").config();
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const XLSX = require("xlsx");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const app = express();
// Hosting platforms terminate HTTPS at a proxy; trust it so secure cookies and client IPs work.
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  console.error("Missing ADMIN_PASSWORD. Copy .env.example to .env and configure it.");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Storage. With DATABASE_URL set (e.g. a free Render PostgreSQL database) everything,
// including the couple photo, is kept in that database, so nothing is lost when a free
// host restarts. Without it, a local SQLite file is used (great for your own computer).
// ---------------------------------------------------------------------------
const STORAGE_DIR = process.env.STORAGE_DIR ? path.resolve(process.env.STORAGE_DIR) : __dirname;
const DATA_DIR = path.join(STORAGE_DIR, "data");
const UPLOAD_DIR = path.join(STORAGE_DIR, "uploads"); // only used for photos uploaded by older versions

function createSqliteStore() {
  const Database = require("better-sqlite3");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(path.join(DATA_DIR, "invitations.sqlite"));
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS guests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      rsvp TEXT DEFAULT 'pending',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (
      key TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  return {
    kind: "SQLite",
    async init() {},
    async listGuests() {
      return db.prepare("SELECT id, name, token, rsvp, created_at FROM guests ORDER BY name COLLATE NOCASE").all();
    },
    async insertGuests(items) {
      const stmt = db.prepare("INSERT OR IGNORE INTO guests(name, token, rsvp) VALUES(?, ?, ?)");
      const run = db.transaction(list => {
        let added = 0;
        for (const g of list) added += stmt.run(g.name, g.token, g.rsvp || "pending").changes;
        return added;
      });
      return run(items);
    },
    async getGuest(token) {
      return db.prepare("SELECT name, rsvp FROM guests WHERE token = ?").get(token);
    },
    async setRsvp(token, choice) {
      return db.prepare("UPDATE guests SET rsvp = ?, updated_at = CURRENT_TIMESTAMP WHERE token = ?").run(choice, token).changes;
    },
    async deleteGuest(id) {
      db.prepare("DELETE FROM guests WHERE id = ?").run(id);
    },
    async getSetting(key) {
      return db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value || "";
    },
    async setSetting(key, value) {
      db.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    },
    async saveFile(key, mime, data) {
      db.prepare(`INSERT INTO files(key, mime, data, updated_at) VALUES(?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = CURRENT_TIMESTAMP`).run(key, mime, data);
    },
    async getFile(key) {
      return db.prepare("SELECT mime, data FROM files WHERE key = ?").get(key);
    }
  };
}

function createPgStore(url) {
  const { Pool } = require("pg");
  const useSsl = process.env.PGSSL === "require" || /render\.com|neon\.tech|supabase\.(co|com)|sslmode=/i.test(url);
  const pool = new Pool({
    connectionString: url,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 5,
    idleTimeoutMillis: 10000,       // drop idle connections quickly: serverless databases (Neon) sleep when idle
    connectionTimeoutMillis: 20000  // allow time for a sleeping database to wake up
  });
  pool.on("error", err => console.error("Database connection error:", err.message));
  // Retry once if a connection was closed while the database was asleep.
  async function q(text, params) {
    try {
      return await pool.query(text, params);
    } catch (e) {
      if (/terminated|ECONNRESET|ETIMEDOUT|closed|timeout/i.test(String(e.message))) return pool.query(text, params);
      throw e;
    }
  }
  return {
    kind: "PostgreSQL",
    async init() {
      await q(`
        CREATE TABLE IF NOT EXISTS guests (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          token TEXT NOT NULL UNIQUE,
          rsvp TEXT DEFAULT 'pending',
          updated_at TIMESTAMPTZ DEFAULT now(),
          created_at TIMESTAMPTZ DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS files (
          key TEXT PRIMARY KEY,
          mime TEXT NOT NULL,
          data BYTEA NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT now()
        );
      `);
    },
    async listGuests() {
      return (await q("SELECT id, name, token, rsvp, created_at FROM guests ORDER BY lower(name)")).rows;
    },
    async insertGuests(items) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        let added = 0;
        for (const g of items) {
          const r = await client.query(
            "INSERT INTO guests(name, token, rsvp) VALUES($1, $2, $3) ON CONFLICT (token) DO NOTHING",
            [g.name, g.token, g.rsvp || "pending"]
          );
          added += r.rowCount;
        }
        await client.query("COMMIT");
        return added;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    async getGuest(token) {
      return (await q("SELECT name, rsvp FROM guests WHERE token = $1", [token])).rows[0];
    },
    async setRsvp(token, choice) {
      return (await q("UPDATE guests SET rsvp = $1, updated_at = now() WHERE token = $2", [choice, token])).rowCount;
    },
    async deleteGuest(id) {
      await q("DELETE FROM guests WHERE id = $1", [id]);
    },
    async getSetting(key) {
      return (await q("SELECT value FROM settings WHERE key = $1", [key])).rows[0]?.value || "";
    },
    async setSetting(key, value) {
      await q(
        "INSERT INTO settings(key, value) VALUES($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        [key, value]
      );
    },
    async saveFile(key, mime, data) {
      await q(
        `INSERT INTO files(key, mime, data, updated_at) VALUES($1, $2, $3, now())
         ON CONFLICT (key) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_at = now()`,
        [key, mime, data]
      );
    },
    async getFile(key) {
      return (await q("SELECT mime, data FROM files WHERE key = $1", [key])).rows[0];
    }
  };
}

const store = process.env.DATABASE_URL ? createPgStore(process.env.DATABASE_URL) : createSqliteStore();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function userError(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}
function safeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function makeToken() {
  return crypto.randomBytes(12).toString("hex");
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  name: "oliviafilo_admin",
  secret: process.env.SESSION_SECRET || "development-only-change-me",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 8 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(__dirname, "public")));
if (fs.existsSync(UPLOAD_DIR)) app.use("/uploads", express.static(UPLOAD_DIR)); // photos from older versions

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const ok = ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype);
    cb(ok ? null : userError("Please upload a JPG, PNG, or WebP image."), ok);
  }
});
const spreadsheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    // Check the extension: browsers/OSes report inconsistent MIME types for Excel/CSV files.
    const ok = [".xlsx", ".xls", ".csv"].includes(path.extname(file.originalname).toLowerCase());
    cb(ok ? null : userError("Please upload an Excel file (.xlsx or .xls)."), ok);
  }
});

function requireAdmin(req, res, next) {
  if (req.session?.isAdmin) return next();
  res.status(401).json({ error: "Please log in again." });
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------
app.post("/api/login", loginLimiter, (req, res) => {
  if (req.body.password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Incorrect password." });
  req.session.isAdmin = true;
  res.json({ ok: true });
});
app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get("/api/me", (req, res) => res.json({ authenticated: !!req.session?.isAdmin }));

app.get("/api/admin/guests", requireAdmin, wrap(async (req, res) => {
  const guests = await store.listGuests();
  res.json({
    guests: guests.map(g => ({ ...g, link: `${BASE_URL}/invite/${g.token}` })),
    stats: {
      total: guests.length,
      attending: guests.filter(g => g.rsvp === "attending").length,
      declined: guests.filter(g => g.rsvp === "declined").length,
      pending: guests.filter(g => g.rsvp === "pending").length
    },
    photos: { couple: await store.getSetting("couple_photo") }
  });
}));

app.post("/api/admin/import", requireAdmin, spreadsheetUpload.single("guestFile"), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose an Excel file first." });
  const items = [];
  try {
    const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
    const norm = k => String(k).trim().toLowerCase();
    const knownHeaders = ["guest name", "guest names", "name", "names", "guest", "guests", "full name"];
    const keys = rows.length ? Object.keys(rows[0]) : [];
    const nameKey = keys.find(k => knownHeaders.includes(norm(k)));
    const idKey = keys.find(k => ["invitation id", "token"].includes(norm(k)));
    const rsvpKey = keys.find(k => norm(k) === "rsvp status");
    if (nameKey) {
      for (const row of rows) {
        const name = String(row[nameKey] ?? "").trim();
        if (!name) continue;
        let token = makeToken();
        let rsvp = "pending";
        // An exported guest list can be imported again to restore the same links and replies.
        if (idKey) {
          const t = String(row[idKey] ?? "").trim().toLowerCase();
          if (/^[a-f0-9]{24}$/.test(t)) {
            token = t;
            const r = rsvpKey ? norm(row[rsvpKey]) : "";
            if (r === "attending" || r === "declined") rsvp = r;
          }
        }
        items.push({ name: name.slice(0, 120), token, rsvp });
      }
    } else {
      // No recognised header: use the first column and treat the first row as data.
      const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
      for (const row of raw) {
        const name = String(row[0] ?? "").trim();
        if (name) items.push({ name: name.slice(0, 120), token: makeToken(), rsvp: "pending" });
      }
    }
  } catch (e) {
    return res.status(400).json({ error: "Could not read that Excel file. Please use .xlsx or .xls." });
  }
  if (!items.length) return res.status(400).json({ error: 'No names found. Add a column headed "Guest Name" or "Name".' });
  const added = await store.insertGuests(items);
  res.json({ ok: true, imported: added, skipped: items.length - added });
}));

app.post("/api/admin/photos/:type", requireAdmin, photoUpload.single("photo"), wrap(async (req, res) => {
  if (req.params.type !== "couple") return res.status(400).json({ error: "Unknown photo type." });
  if (!req.file) return res.status(400).json({ error: "Choose an image." });
  await store.saveFile("couple", req.file.mimetype, req.file.buffer);
  const url = `/media/couple?v=${Date.now()}`;
  await store.setSetting("couple_photo", url);
  res.json({ ok: true, url });
}));

app.get("/api/admin/export", requireAdmin, wrap(async (req, res) => {
  const guests = await store.listGuests();
  const ws = XLSX.utils.aoa_to_sheet([["Guest Name", "Invitation Link", "RSVP Status", "Invitation ID"]]);
  guests.forEach((g, i) => {
    const link = `${BASE_URL}/invite/${g.token}`;
    const r = i + 2;
    // The guest's name is a clickable hyperlink to their own invitation.
    ws[`A${r}`] = { t: "s", v: g.name, l: { Target: link, Tooltip: `Open ${g.name}'s invitation` } };
    ws[`B${r}`] = { t: "s", v: link, l: { Target: link } };
    ws[`C${r}`] = { t: "s", v: g.rsvp };
    ws[`D${r}`] = { t: "s", v: g.token };
  });
  ws["!ref"] = `A1:D${guests.length + 1}`;
  ws["!cols"] = [{ wch: 30 }, { wch: 62 }, { wch: 14 }, { wch: 28 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Invitations");
  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  res.setHeader("Content-Disposition", 'attachment; filename="Filobatir-and-Olivia-guest-links.xlsx"');
  res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(buffer);
}));

app.delete("/api/admin/guests/:id", requireAdmin, wrap(async (req, res) => {
  await store.deleteGuest(Number(req.params.id));
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Public pages
// ---------------------------------------------------------------------------
app.get("/media/:key", wrap(async (req, res) => {
  if (req.params.key !== "couple") return res.status(404).end();
  const file = await store.getFile("couple");
  if (!file) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.set("Cross-Origin-Resource-Policy", "cross-origin"); // lets WhatsApp and other apps load the preview image
  res.type(file.mime).send(file.data);
}));

app.get("/invite/:token", wrap(async (req, res) => {
  const guest = await store.getGuest(req.params.token);
  if (!guest) return res.status(404).send("<h1>Invitation not found</h1><p>Please check the link sent to you.</p>");
  const couplePhoto = await store.getSetting("couple_photo");
  const name = safeText(guest.name);
  const photo = couplePhoto
    ? `<div class="photo-frame reveal" style="--d:.5s"><img class="couple-photo" src="${safeText(couplePhoto)}" alt="Filobatir and Olivia"></div>`
    : `<div class="photo-frame photo-placeholder reveal" style="--d:.5s"><span>F</span><i>&hearts;</i><span>O</span></div>`;
  const pageUrl = `${BASE_URL}/invite/${req.params.token}`;
  const previewImage = couplePhoto ? (couplePhoto.startsWith("http") ? couplePhoto : `${BASE_URL}${couplePhoto}`) : "";
  const previewTags = `<meta property="og:type" content="website">
<meta property="og:site_name" content="Filobatir &amp; Olivia">
<meta property="og:title" content="You're invited | Filobatir &amp; Olivia">
<meta property="og:description" content="Dear ${name}, join us in celebrating our engagement. Friday, January 8, 2027.">
<meta property="og:url" content="${safeText(pageUrl)}">
${previewImage ? `<meta property="og:image" content="${safeText(previewImage)}">\n<meta name="twitter:card" content="summary_large_image">` : ""}`;
  const clientData = JSON.stringify({ token: req.params.token, name: guest.name, rsvp: guest.rsvp }).replace(/</g, "\\u003c");
  res.send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Filobatir &amp; Olivia | You're Invited</title>
${previewTags}
<link rel="stylesheet" href="/styles.css"></head>
<body class="invite-body">
<div class="petals" id="petals" aria-hidden="true"></div>
<main class="invite-wrap">
  <div class="invite-card">
    <div class="top-flower reveal" style="--d:.1s">❀</div>
    <p class="eyebrow reveal" style="--d:.2s">YOU ARE INVITED</p>
    <p class="dear reveal" style="--d:.35s">Dear ${name},</p>
    ${photo}
    <h1 class="couple-names reveal" style="--d:.75s">Filobatir <span>&amp;</span> Olivia</h1>
    <p class="invite-copy reveal" style="--d:.95s">Celebrating our engagement<br>with our family and friends</p>
    <div class="ornament reveal" style="--d:1.1s"><b>✦</b><b>✦</b><b>✦</b></div>
    <p class="date reveal" style="--d:1.2s">FRIDAY, JANUARY 8, 2027</p>
    <p class="time reveal" style="--d:1.3s">7:00 PM</p>
    <p class="venue reveal" style="--d:1.4s">Life Eye Resort</p>
    <p class="closing reveal" style="--d:1.55s">Your presence will make our celebration even more special.</p>
    <div class="countdown reveal" id="countdown" style="--d:1.7s" data-date="2027-01-08T19:00:00+02:00" aria-label="Countdown to the celebration"></div>
    <div class="rsvp-area reveal" style="--d:1.85s">
      <p class="rsvp-title">Will you be joining us?</p>
      <button class="rsvp-btn pulse" data-choice="attending">Joyfully Accept</button>
      <button class="rsvp-btn secondary" data-choice="declined">Regretfully Decline</button>
    </div>
    <p class="footer-mark reveal" style="--d:2s">WITH LOVE · FILOBATIR &amp; OLIVIA</p>
  </div>
</main>
<div class="modal" id="rsvp-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-icon" id="modal-icon"></div>
    <h2 id="modal-title"></h2>
    <p id="modal-text"></p>
    <button class="rsvp-btn" id="modal-close">Close</button>
  </div>
</div>
<script>window.INVITATION=${clientData};</script>
<script src="/invite.js"></script>
</body></html>`);
}));

app.post("/api/rsvp/:token", rateLimit({ windowMs: 15 * 60 * 1000, limit: 20 }), wrap(async (req, res) => {
  const choice = req.body.choice;
  if (!["attending", "declined"].includes(choice)) return res.status(400).json({ error: "Invalid response." });
  const changed = await store.setRsvp(req.params.token, choice);
  if (!changed) return res.status(404).json({ error: "Invitation not found." });
  res.json({ ok: true });
}));

app.get("/health", (_, res) => res.json({ ok: true }));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  let status = err.status || 500;
  let message = err.message;
  if (err instanceof multer.MulterError) {
    status = 400;
    message = err.code === "LIMIT_FILE_SIZE" ? "That file is too large." : err.message;
  }
  if (status >= 500) message = "Something went wrong on the server. Please try again.";
  res.status(status).json({ error: message });
});

async function main() {
  await store.init();
  app.listen(PORT, () => console.log(`Filobatir & Olivia invitation app running on ${BASE_URL} (${store.kind} storage)`));
}
main().catch(err => {
  console.error("Startup failed:", err);
  process.exit(1);
});
