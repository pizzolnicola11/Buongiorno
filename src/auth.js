import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from './store.js';

const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 30 * 24 * 3600 * 1000;
const COOKIE = 'pl_host';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), key);
}

// Confronto a vuoto quando l'email non esiste, così i tempi di risposta non la rivelano.
const DUMMY = await hashPassword(crypto.randomUUID());

/** Imposta l'unico account host (lo crea o ne sostituisce le credenziali) e chiude le sessioni aperte. */
export async function setHost(db, email, password) {
  email = String(email ?? '').trim().toLowerCase();
  if (!/^\S+@\S+$/.test(email)) throw new AppError(400, 'Email non valida.');
  if (typeof password !== 'string' || password.length < 10) {
    throw new AppError(400, 'La password deve avere almeno 10 caratteri.');
  }
  const hash = await hashPassword(password);
  db.exec('DELETE FROM sessions');
  db.prepare(`INSERT INTO hosts (id, email, password) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, password = excluded.password`).run(email, hash);
}

export const getHost = (db) => db.prepare('SELECT * FROM hosts WHERE id = 1').get();
export const randomPassword = () => crypto.randomBytes(12).toString('base64url');

export function createAuth(db, { secure }) {
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure, path: '/' };
  const readToken = (req) =>
    (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);

  function openSession(res) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, 1, ?)').run(sha256(token), Date.now() + SESSION_MS);
    res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS });
  }

  return {
    async login(req, res) {
      const { email, password } = req.body ?? {};
      const host = getHost(db);
      const match = host && host.email === String(email ?? '').trim().toLowerCase();
      const ok = await checkPassword(String(password ?? ''), match ? host.password : DUMMY);
      if (!match || !ok) throw new AppError(401, 'Email o password errate.');
      openSession(res);
      return host.email;
    },
    logout(req, res) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(readToken(req) || ''));
      res.clearCookie(COOKIE, cookieOptions);
    },
    async changePassword(req, res) {
      const { current, next } = req.body ?? {};
      const host = getHost(db);
      if (!(await checkPassword(String(current ?? ''), host.password))) {
        throw new AppError(400, 'La password attuale non è corretta.');
      }
      await setHost(db, host.email, next);
      openSession(res);
    },
    requireHost(req, res, next) {
      const token = readToken(req);
      const row = token && db.prepare(`SELECT h.email FROM sessions s JOIN hosts h ON h.id = s.host_id
        WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), Date.now());
      if (!row) throw new AppError(401, 'Accedi per continuare.');
      req.hostEmail = row.email;
      next();
    },
  };
}

/** Limite in memoria: basta, perché l'app gira in un solo processo. */
export function rateLimit(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    let entry = hits.get(req.ip);
    if (!entry || entry.reset < now) hits.set(req.ip, (entry = { n: 0, reset: now + windowMs }));
    if (++entry.n > max) throw new AppError(429, 'Troppi tentativi. Riprova tra qualche minuto.');
    next();
  };
}
