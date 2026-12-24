/* ==========================================================================
   SQLite data layer (Node's built-in node:sqlite — no native build needed).
   The database lives in ./data/site.db (or DATA_DIR) and is NEVER statically
   served: the web server only exposes explicit page routes and /assets.
   ========================================================================== */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data');

export const GUIDE_PAGES = ['knee', 'spine', 'fracture'];
export const STATUSES = ['draft', 'published'];

let _db = null;

function nowIso() {
  return new Date().toISOString();
}

export function getDb() {
  if (_db) return _db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(path.join(DATA_DIR, 'site.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stories (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      title        TEXT NOT NULL,
      body         TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      published_at TEXT,
      image        TEXT
    );
    CREATE TABLE IF NOT EXISTS cases (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      title        TEXT NOT NULL,
      summary      TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      published_at TEXT,
      image        TEXT
    );
    CREATE TABLE IF NOT EXISTS guides (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      page         TEXT NOT NULL CHECK (page IN ('knee', 'spine', 'fracture')),
      title        TEXT NOT NULL,
      summary      TEXT NOT NULL,
      body         TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      published_at TEXT
    );
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      email      TEXT NOT NULL,
      message    TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  // Migration for existing databases: optional image column for cases and stories.
  const tableInfo = (table) => db.prepare('PRAGMA table_info(' + table + ')').all();
  for (const table of ['cases', 'stories']) {
    if (!tableInfo(table).some((c) => c.name === 'image')) db.exec('ALTER TABLE ' + table + ' ADD COLUMN image TEXT');
  }
  _db = db;
  return db;
}

/* ------------------------------- Admin users ------------------------------ */

export function getAdminByUsername(username) {
  return getDb().prepare('SELECT id, username, password_hash FROM admin_users WHERE username = ?').get(username) || null;
}

export function countAdmins() {
  return Number(getDb().prepare('SELECT COUNT(*) AS n FROM admin_users').get().n);
}

/** Replace the single administrator account and invalidate every session. */
export function replaceAdmin(username, passwordHash) {
  const db = getDb();
  const now = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM sessions').run();
    db.prepare('DELETE FROM admin_users').run();
    db.prepare('INSERT INTO admin_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(username, passwordHash, now, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/* -------------------------------- Sessions -------------------------------- */

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function createSession(userId, ttlMs) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now, now + ttlMs);
  return token;
}

export function getSessionUser(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const db = getDb();
  const key = hashToken(token);
  const row = db.prepare(`
    SELECT s.expires_at, u.id AS user_id, u.username
    FROM sessions s JOIN admin_users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(key);
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(key);
    return null;
  }
  return { id: Number(row.user_id), username: row.username };
}

export function deleteSession(token) {
  if (!token || typeof token !== 'string') return;
  getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

/* --------------------------------- Content -------------------------------- */

const SORTS = {
  admin: 'updated_at DESC, id DESC',
  public: 'published_at DESC, id DESC',
};

/* --- Patient stories (Home) --- */
export function listStories(publishedOnly = false) {
  const db = getDb();
  if (publishedOnly) {
    return db.prepare("SELECT id, title, body, status, published_at, updated_at, image FROM stories WHERE status = 'published' ORDER BY " + SORTS.public).all();
  }
  return db.prepare('SELECT id, title, body, status, published_at, created_at, updated_at, image FROM stories ORDER BY ' + SORTS.admin).all();
}

export function getStory(id) {
  return getDb().prepare('SELECT id, title, body, status, published_at, created_at, updated_at, image FROM stories WHERE id = ?').get(id) || null;
}

export function createStory({ title, body, status, image }) {
  const db = getDb();
  const now = nowIso();
  const res = db.prepare('INSERT INTO stories (title, body, status, image, created_at, updated_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(title, body, status, image || null, now, now, status === 'published' ? now : null);
  return getStory(Number(res.lastInsertRowid));
}

export function updateStory(id, { title, body, status, image }) {
  const existing = getStory(id);
  if (!existing) return null;
  const now = nowIso();
  const publishedAt = status === 'published' ? (existing.published_at || now) : null;
  const imageValue = image === undefined ? existing.image : (image || null);
  getDb().prepare('UPDATE stories SET title = ?, body = ?, status = ?, image = ?, updated_at = ?, published_at = ? WHERE id = ?')
    .run(title, body, status, imageValue, now, publishedAt, id);
  return getStory(id);
}

export function deleteStory(id) {
  return getDb().prepare('DELETE FROM stories WHERE id = ?').run(id).changes > 0;
}

/* --- Patient cases (Patient Cases page) --- */
export function listCases(publishedOnly = false) {
  const db = getDb();
  if (publishedOnly) {
    return db.prepare("SELECT id, title, summary, status, published_at, updated_at, image FROM cases WHERE status = 'published' ORDER BY " + SORTS.public).all();
  }
  return db.prepare('SELECT id, title, summary, status, published_at, created_at, updated_at, image FROM cases ORDER BY ' + SORTS.admin).all();
}

export function getCase(id) {
  return getDb().prepare('SELECT id, title, summary, status, published_at, created_at, updated_at, image FROM cases WHERE id = ?').get(id) || null;
}

export function createCase({ title, summary, status, image }) {
  const db = getDb();
  const now = nowIso();
  const res = db.prepare('INSERT INTO cases (title, summary, status, image, created_at, updated_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(title, summary, status, image || null, now, now, status === 'published' ? now : null);
  return getCase(Number(res.lastInsertRowid));
}

export function updateCase(id, { title, summary, status, image }) {
  const existing = getCase(id);
  if (!existing) return null;
  const now = nowIso();
  const publishedAt = status === 'published' ? (existing.published_at || now) : null;
  const imageValue = image === undefined ? existing.image : (image || null);
  getDb().prepare('UPDATE cases SET title = ?, summary = ?, status = ?, image = ?, updated_at = ?, published_at = ? WHERE id = ?')
    .run(title, summary, status, imageValue, now, publishedAt, id);
  return getCase(id);
}

export function deleteCase(id) {
  return getDb().prepare('DELETE FROM cases WHERE id = ?').run(id).changes > 0;
}

/* --- Treatment guides (Knee / Spine / Fracture) --- */
export function listGuides(publishedOnly = false, page = null) {
  const db = getDb();
  const where = [];
  const params = [];
  if (publishedOnly) where.push("status = 'published'");
  if (page) { where.push('page = ?'); params.push(page); }
  const sql = 'SELECT id, page, title, summary, body, status, published_at, updated_at FROM guides'
    + (where.length ? ' WHERE ' + where.join(' AND ') : '')
    + ' ORDER BY ' + (publishedOnly ? SORTS.public : SORTS.admin);
  const rows = db.prepare(sql).all(...params);
  if (!page) return rows;
  return rows;
}

export function getGuide(id) {
  return getDb().prepare('SELECT id, page, title, summary, body, status, published_at, created_at, updated_at FROM guides WHERE id = ?').get(id) || null;
}

export function createGuide({ page, title, summary, body, status }) {
  const db = getDb();
  const now = nowIso();
  const res = db.prepare('INSERT INTO guides (page, title, summary, body, status, created_at, updated_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(page, title, summary, body, status, now, now, status === 'published' ? now : null);
  return getGuide(Number(res.lastInsertRowid));
}

export function updateGuide(id, { page, title, summary, body, status }) {
  const existing = getGuide(id);
  if (!existing) return null;
  const now = nowIso();
  const publishedAt = status === 'published' ? (existing.published_at || now) : null;
  getDb().prepare('UPDATE guides SET page = ?, title = ?, summary = ?, body = ?, status = ?, updated_at = ?, published_at = ? WHERE id = ?')
    .run(page, title, summary, body, status, now, publishedAt, id);
  return getGuide(id);
}

export function deleteGuide(id) {
  return getDb().prepare('DELETE FROM guides WHERE id = ?').run(id).changes > 0;
}

/* --- Visitor reviews (Home, below patient stories) --- */
export function listReviews() {
  return getDb().prepare('SELECT id, name, message, created_at FROM reviews ORDER BY created_at DESC, id DESC').all();
}

export function getReview(id) {
  return getDb().prepare('SELECT id, name, message, created_at FROM reviews WHERE id = ?').get(id) || null;
}

export function createReview({ name, email, message }) {
  const db = getDb();
  const now = nowIso();
  const res = db.prepare('INSERT INTO reviews (name, email, message, created_at) VALUES (?, ?, ?, ?)')
    .run(name, email, message, now);
  return getReview(Number(res.lastInsertRowid));
}

export function deleteReview(id) {
  return getDb().prepare('DELETE FROM reviews WHERE id = ?').run(id).changes > 0;
}

/* --------------------------------- Settings ------------------------------- */

export function getSettings() {
  const rows = getDb().prepare('SELECT key, value FROM settings').all();
  const out = { phone: '', about: '' };
  for (const row of rows) {
    if (row.key === 'phone' && typeof row.value === 'string') out.phone = row.value;
    if (row.key === 'about' && typeof row.value === 'string') out.about = row.value;
  }
  return out;
}

export function setSettings(patch) {
  const db = getDb();
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  if (Object.prototype.hasOwnProperty.call(patch, 'phone')) stmt.run('phone', String(patch.phone ?? ''));
  if (Object.prototype.hasOwnProperty.call(patch, 'about')) stmt.run('about', String(patch.about ?? ''));
  return getSettings();
}

/* --------------------------- Public (published only) ----------------------- */

export function getPublicContent() {
  const guides = { knee: [], spine: [], fracture: [] };
  for (const g of listGuides(true)) {
    const bucket = guides[g.page];
    if (bucket) bucket.push({ id: Number(g.id), title: g.title, summary: g.summary, body: g.body, publishedAt: g.published_at });
  }
  return {
    stories: listStories(true).map(s => ({ id: Number(s.id), title: s.title, body: s.body, image: s.image || null, publishedAt: s.published_at })),
    cases: listCases(true).map(c => ({ id: Number(c.id), title: c.title, summary: c.summary, image: c.image || null, publishedAt: c.published_at })),
    reviews: listReviews().map(r => ({ id: Number(r.id), name: r.name, message: r.message, createdAt: r.created_at })),
    guides,
    settings: getSettings(),
  };
}
