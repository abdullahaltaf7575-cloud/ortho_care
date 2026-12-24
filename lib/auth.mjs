/* ==========================================================================
   Server-side authentication helpers.

   - Passwords are hashed with scrypt (memory-hard KDF from node:crypto) and
     a per-user random salt. Only the hash is stored (SQLite, server-side).
   - Sessions are random 256-bit tokens. The database stores only a SHA-256
     of the token; the raw token exists only in the browser's HttpOnly,
     SameSite=Strict cookie.
   - A small in-memory limiter slows down password guessing.
   ========================================================================== */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  getAdminByUsername, createSession, getSessionUser, deleteSession,
} from './db.mjs';

const scryptAsync = promisify(crypto.scrypt);

/* ------------------------------ Password hash ----------------------------- */

const SCRYPT_N = 65536;   // CPU/memory cost
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 192 * 1024 * 1024;

export const PASSWORD_MIN_LENGTH = 10;

export async function hashPassword(password) {
  if (typeof password !== 'string') throw new TypeError('Password must be a string');
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    // Refuse absurd parameters (defensive, in case a stored hash was tampered with).
    if (N < 16384 || N > 262144 || r < 8 || r > 16 || p < 1 || p > 4) return false;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (!salt.length || !expected.length) return false;
    const actual = await scryptAsync(password, salt, expected.length, { N, r, p, maxmem: 256 * 1024 * 1024 });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// A throw-away hash so failed logins for unknown usernames take the same time
// as failed logins for existing usernames (prevents username enumeration).
let dummyHashPromise = null;
function getDummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(crypto.randomBytes(24).toString('hex'));
  return dummyHashPromise;
}

export async function verifyLogin(username, password) {
  const user = getAdminByUsername(username);
  if (!user) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }
  const ok = await verifyPassword(password, user.password_hash);
  return ok ? { id: Number(user.id), username: user.username } : null;
}

/* -------------------------------- Sessions -------------------------------- */

export const SESSION_COOKIE = 'ortho_admin_sid';
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

function isSecureRequest(req) {
  return process.env.COOKIE_SECURE === '1' || process.env.NODE_ENV === 'production' || req.secure;
}

export function parseCookies(req) {
  const header = req.headers && req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

export function getSessionToken(req) {
  return parseCookies(req)[SESSION_COOKIE] || null;
}

export function startSession(req, res, userId) {
  const token = createSession(userId, SESSION_TTL_MS);
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function endSession(req, res) {
  const token = getSessionToken(req);
  if (token) deleteSession(token);
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

/** Attaches req.admin (or null) for every request. Never throws. */
export function attachAdmin(req, res, next) {
  req.admin = null;
  try {
    const token = getSessionToken(req);
    if (token) req.admin = getSessionUser(token);
  } catch (err) {
    console.error('session lookup failed:', err.message);
  }
  next();
}

export function requirePageAuth(req, res, next) {
  if (req.admin) return next();
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, '/admin');
}

export function requireApiAuth(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.admin) return next();
  return res.status(401).json({ error: 'Authentication required.' });
}

/* ---------------------------- CSRF / origin check -------------------------- */

function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.host === host && (u.protocol === 'http:' || u.protocol === 'https:');
  } catch {
    return false;
  }
}

/**
 * Defence in depth on top of SameSite=Strict cookies: every state-changing
 * admin API request must come from our own pages (matching Origin) and carry
 * the custom X-Requested-With header (not possible cross-site without CORS).
 */
export function requireSameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const host = req.headers.host;
  let ok = false;
  if (req.headers.origin) {
    ok = sameOrigin(req);
  } else if (req.headers.referer) {
    try { ok = new URL(req.headers.referer).host === host; } catch { ok = false; }
  }
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') ok = false;
  if (!ok) return res.status(403).json({ error: 'Request blocked (invalid origin).' });
  return next();
}

/* ------------------------------ Login limiter ------------------------------ */

const MAX_FAILURES = 5;
const WINDOW_MS = 10 * 60 * 1000;      // failures counted within 10 minutes
const LOCK_MS = 10 * 60 * 1000;        // lockout after too many failures

const attempts = new Map();            // ip -> { count, firstAt, lockedUntil }

function prune(now) {
  if (attempts.size < 500) return;
  for (const [key, v] of attempts) {
    if (v.lockedUntil <= now && now - v.firstAt > WINDOW_MS) attempts.delete(key);
  }
}

export function checkLoginAllowed(ip) {
  const now = Date.now();
  prune(now);
  const rec = attempts.get(ip);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  if (rec.lockedUntil > now) return { allowed: false, retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000) };
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  let rec = attempts.get(ip);
  if (!rec || now - rec.firstAt > WINDOW_MS) rec = { count: 0, firstAt: now, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= MAX_FAILURES) rec.lockedUntil = now + LOCK_MS;
  attempts.set(ip, rec);
}

export function resetLoginFailures(ip) {
  attempts.delete(ip);
}
