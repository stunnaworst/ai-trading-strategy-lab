// =============================================================================
//  admin.js — one admin sign-in for everything that changes the lab.
//
//  Visitors can look. Only the signed-in admin can use the kill switch, approve
//  trades, change accounts, run analysis or see the TradingView setup.
//
//  Secrets live OUTSIDE the project, in ~/.config/ai-trading-lab/ (mode 0600):
//    admin.json          scrypt password hash, cookie-signing secret, webhook key
//    admin-password.txt  the first password, generated once; deleted as soon as
//                        the admin sets their own
//  Nothing secret is stored in the repo, the database or the audit log.
// =============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, scryptSync, createHmac, timingSafeEqual } from 'node:crypto';
import { audit } from '../store/audit.js';

const DIR = process.env.LAB_ADMIN_DIR || path.join(os.homedir(), '.config', 'ai-trading-lab');
const FILE = path.join(DIR, 'admin.json');
const PASSWORD_FILE = path.join(DIR, 'admin-password.txt');
const COOKIE = '__Host-lab_admin';
const SESSION_MS = 12 * 3600_000;

const hash = (password, salt) => scryptSync(password, salt, 32).toString('hex');
const writePrivate = (file, text) => {
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
};
/** Constant-time compare of two strings of any length. */
const same = (a, b) => {
  const h = (s) => createHmac('sha256', 'cmp').update(String(s)).digest();
  return timingSafeEqual(h(a), h(b));
};

function load() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(FILE)) return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  // First boot: make a password, a cookie secret and a webhook key.
  const password = randomBytes(15).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  const s = {
    salt, hash: hash(password, salt),
    sessionSecret: randomBytes(32).toString('hex'),
    webhookKey: randomBytes(24).toString('base64url'),
  };
  writePrivate(FILE, JSON.stringify(s, null, 2));
  writePrivate(PASSWORD_FILE, `${password}\n`);
  audit('system', 'Admin sign-in created. The first password is in a private file on this computer.', {}, 'system');
  return s;
}
let secrets = load();

export const webhookKey = () => secrets.webhookKey;
export const checkWebhookKey = (key) => typeof key === 'string' && same(key, secrets.webhookKey);

// --- Sessions: "<expiry>.<signature>" in an HttpOnly cookie -------------------
const sign = (exp) => createHmac('sha256', secrets.sessionSecret).update(String(exp)).digest('hex');

// SameSite=None + Partitioned lets the page work inside the preview frame; the
// Origin check in guardWrites() covers cross-site requests.
const cookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAge}`;

export function isAdmin(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!raw) return false;
  const [exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  return Number(exp) > Date.now() && !!sig && same(sig, sign(exp));
}

// --- Login throttling ---------------------------------------------------------
const WINDOW_MS = 15 * 60_000;
const fails = new Map(); // ip -> [timestamps]; '*' counts everyone
const recent = (key) => (fails.get(key) || []).filter((t) => t > Date.now() - WINDOW_MS);
const clientIp = (req) => String(req.headers['cf-connecting-ip']
  || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress);

export function login(req, res) {
  const ip = clientIp(req);
  if (recent(ip).length >= 5 || recent('*').length >= 60) {
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  }
  const password = String(req.body?.password || '').slice(0, 200);
  if (!same(hash(password, secrets.salt), secrets.hash)) {
    if (fails.size > 5000) fails.clear();
    for (const k of [ip, '*']) fails.set(k, [...recent(k), Date.now()]);
    audit('system', 'Admin sign-in failed.', {}, 'system');
    return res.status(401).json({ error: 'Wrong password.' });
  }
  fails.delete(ip);
  const exp = Date.now() + SESSION_MS;
  res.setHeader('Set-Cookie', cookie(`${exp}.${sign(exp)}`, SESSION_MS / 1000));
  audit('system', 'Admin signed in.', {}, 'admin');
  res.json({ admin: true });
}

export function logout(_req, res) {
  res.setHeader('Set-Cookie', cookie('', 0));
  res.json({ admin: false });
}

/** Set a new password. Signs every other session out. */
export function changePassword(req, res) {
  const { current = '', next = '' } = req.body || {};
  if (!same(hash(String(current), secrets.salt), secrets.hash)) return res.status(400).json({ error: 'Current password is wrong.' });
  if (String(next).length < 12 || String(next).length > 200) return res.status(400).json({ error: 'Use at least 12 characters.' });
  const salt = randomBytes(16).toString('hex');
  secrets = { ...secrets, salt, hash: hash(String(next), salt), sessionSecret: randomBytes(32).toString('hex') };
  writePrivate(FILE, JSON.stringify(secrets, null, 2));
  fs.rmSync(PASSWORD_FILE, { force: true });
  const exp = Date.now() + SESSION_MS;
  res.setHeader('Set-Cookie', cookie(`${exp}.${sign(exp)}`, SESSION_MS / 1000));
  audit('system', 'Admin password changed; other sessions signed out.', {}, 'admin');
  res.json({ ok: true });
}

// --- Middleware ---------------------------------------------------------------
export function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  res.status(401).json({ error: 'Admin sign-in needed.', needAdmin: true });
}

/** Every write needs the admin, except signing in and the TradingView webhook. */
const OPEN_WRITES = new Set(['/admin/login', '/admin/logout', '/tradingview/webhook']);
export function guardWrites(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path === '/tradingview/webhook') return next(); // checked by its own key
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch { /* "null" origin */ }
    if (host !== req.headers.host) return res.status(403).json({ error: 'Cross-site request refused.' });
  }
  if (OPEN_WRITES.has(req.path)) return next();
  return requireAdmin(req, res, next);
}
