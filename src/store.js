import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { GOAL } from './config.js';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  blocked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Registro dei movimenti: il saldo si ricava sempre da qui. Un movimento annullato resta visibile.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('stamp','redeem')),
  qty INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  request_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  voided_at INTEGER
);
CREATE INDEX IF NOT EXISTS events_card ON events(card_id);
CREATE TABLE IF NOT EXISTS hosts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_devices (
  device_id TEXT NOT NULL,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  push_token TEXT NOT NULL,
  PRIMARY KEY (device_id, card_id)
);`;

const BALANCE = `
  SELECT c.*,
    COALESCE(SUM(CASE WHEN e.type='stamp' THEN e.qty END), 0) AS total,
    COALESCE(SUM(CASE WHEN e.type='redeem' THEN e.qty END), 0) AS redeemed,
    MAX(e.created_at) AS last_event_at
  FROM cards c LEFT JOIN events e ON e.card_id = c.id AND e.voided_at IS NULL`;

const EVENTS = `
  SELECT e.id, e.type, e.qty, e.note, e.created_at AS createdAt, e.voided_at AS voidedAt,
         c.name, c.code
  FROM events e JOIN cards c ON c.id = e.card_id`;

/** Niente 0/O, 1/I/L: il codice si deve poter leggere e dettare. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newCode = () =>
  'PL-' + Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');

export function balance(total, redeemed) {
  const available = Math.floor(total / GOAL) - redeemed;
  const partial = total % GOAL;
  // Appena completata, la tessera resta piena finché il premio non viene riscosso.
  const slices = partial === 0 && available > 0 ? GOAL : partial;
  return { total, redeemed, available, slices, goal: GOAL };
}

function toCard(row) {
  return {
    id: row.id, code: row.code, token: row.token, name: row.name, phone: row.phone,
    note: row.note, blocked: !!row.blocked, createdAt: row.created_at,
    updatedAt: row.updated_at, lastEventAt: row.last_event_at,
    ...balance(row.total, row.redeemed),
  };
}

function cleanName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 60) throw new AppError(400, 'Scrivi un nome tra 2 e 60 caratteri.');
  return name;
}

export function cleanPhone(value) {
  const raw = String(value ?? '').trim();
  if (!/^[+\d\s().\-/]+$/.test(raw)) throw new AppError(400, 'Scrivi un numero di telefono valido.');
  let digits = raw.replace(/[^\d+]/g, '').replace(/^00/, '+');
  if (/^\+39/.test(digits)) digits = digits.slice(3);
  if (!/^\+?\d{6,15}$/.test(digits)) throw new AppError(400, 'Scrivi un numero di telefono valido.');
  return digits;
}

const cleanNote = (value) => String(value ?? '').trim().slice(0, 300);

export function openStore(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  const find = (column, value) => {
    const row = db.prepare(`${BALANCE} WHERE c.${column} = ? GROUP BY c.id`).get(value);
    return row ? toCard(row) : null;
  };
  const must = (card) => {
    if (!card) throw new AppError(404, 'Tessera non trovata.');
    return card;
  };
  const byCode = (code) => must(find('code', String(code).trim().toUpperCase()));
  // Strettamente crescente: Wallet lo usa per sapere cosa è cambiato.
  const touch = (id) =>
    db.prepare('UPDATE cards SET updated_at = MAX(?, updated_at + 1) WHERE id = ?').run(Date.now(), id);
  const phoneTaken = (phone, exceptId = 0) =>
    !!db.prepare('SELECT 1 FROM cards WHERE phone = ? AND id <> ?').get(phone, exceptId);

  return {
    db,
    close: () => db.close(),
    byCode,
    byToken: (token) => must(find('token', String(token))),

    createCard({ name, phone, note }) {
      const values = [cleanName(name), cleanPhone(phone), cleanNote(note)];
      if (phoneTaken(values[1])) {
        throw new AppError(409, 'Questo numero ha già una tessera. Chiedi in cassa di riaprirla sul tuo telefono.');
      }
      const now = Date.now();
      const code = newCode();
      db.prepare('INSERT INTO cards (code, token, name, phone, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(code, crypto.randomBytes(24).toString('base64url'), ...values, now, now);
      return byCode(code);
    },

    updateCard(code, patch) {
      const card = byCode(code);
      const name = patch.name === undefined ? card.name : cleanName(patch.name);
      const phone = patch.phone === undefined ? card.phone : cleanPhone(patch.phone);
      const note = patch.note === undefined ? card.note : cleanNote(patch.note);
      const blocked = patch.blocked === undefined ? card.blocked : patch.blocked === true;
      if (phoneTaken(phone, card.id)) throw new AppError(409, 'Un altro cliente usa già questo numero.');
      db.prepare('UPDATE cards SET name=?, phone=?, note=?, blocked=? WHERE id=?')
        .run(name, phone, note, blocked ? 1 : 0, card.id);
      touch(card.id);
      return byCode(code);
    },

    deleteCard(code) {
      db.prepare('DELETE FROM cards WHERE id = ?').run(byCode(code).id);
    },

    listCards(query = '') {
      const q = String(query).trim().replace(/[\\%_]/g, '\\$&');
      const digits = /[a-z]/i.test(q) ? '' : q.replace(/\D/g, '');
      return db.prepare(`${BALANCE}
        WHERE c.name LIKE ? ESCAPE '\\' OR c.code LIKE ? ESCAPE '\\' OR (? <> '' AND c.phone LIKE ?)
        GROUP BY c.id ORDER BY COALESCE(MAX(e.created_at), c.created_at) DESC LIMIT 200`)
        .all(`%${q}%`, `%${q}%`, digits, `%${digits}%`).map(toCard);
    },

    addEvent(code, { type, qty = 1, note, requestId }) {
      return tx(() => {
        const card = byCode(code);
        // Doppio tocco o rete instabile: la stessa richiesta vale una volta sola.
        if (requestId && db.prepare('SELECT 1 FROM events WHERE request_id = ?').get(String(requestId))) return card;
        if (card.blocked) throw new AppError(409, 'La tessera è bloccata. Sbloccala per continuare.');
        if (type === 'redeem') {
          if (card.available < 1) throw new AppError(409, 'Nessuna margherita da riscuotere.');
          qty = 1;
        } else if (type === 'stamp') {
          if (!Number.isInteger(qty) || qty === 0 || Math.abs(qty) > 50) {
            throw new AppError(400, 'I timbri devono essere un numero intero tra 1 e 50.');
          }
          const total = card.total + qty;
          if (total < 0) throw new AppError(409, `La tessera ha solo ${card.total} timbri.`);
          if (balance(total, card.redeemed).available < 0) {
            throw new AppError(409, 'Questi timbri sono già serviti per una margherita riscossa.');
          }
        } else {
          throw new AppError(400, 'Operazione sconosciuta.');
        }
        db.prepare('INSERT INTO events (card_id, type, qty, note, request_id, created_at) VALUES (?,?,?,?,?,?)')
          .run(card.id, type, qty, cleanNote(note), requestId ? String(requestId) : null, Date.now());
        touch(card.id);
        return byCode(code);
      });
    },

    voidEvent(id) {
      return tx(() => {
        const event = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(id) || 0);
        if (!event) throw new AppError(404, 'Movimento non trovato.');
        const card = find('id', event.card_id);
        if (event.voided_at) return card;
        const total = card.total - (event.type === 'stamp' ? event.qty : 0);
        const redeemed = card.redeemed - (event.type === 'redeem' ? event.qty : 0);
        if (total < 0 || balance(total, redeemed).available < 0) {
          throw new AppError(409, 'Questi timbri sono già serviti per una margherita riscossa. Annulla prima la riscossione.');
        }
        db.prepare('UPDATE events SET voided_at = ? WHERE id = ?').run(Date.now(), event.id);
        touch(card.id);
        return find('id', card.id);
      });
    },

    cardEvents: (cardId) => db.prepare(`${EVENTS} WHERE e.card_id = ? ORDER BY e.id DESC LIMIT 100`).all(cardId),
    listEvents: (before) =>
      db.prepare(`${EVENTS} WHERE e.id < ? ORDER BY e.id DESC LIMIT 50`).all(Number(before) || Number.MAX_SAFE_INTEGER),
    allEvents: () => db.prepare(`${EVENTS} ORDER BY e.id`).all(),

    stats() {
      const midnight = new Date().setHours(0, 0, 0, 0);
      const today = db.prepare(`SELECT
          COALESCE(SUM(CASE WHEN type='stamp' THEN qty END), 0) AS stampsToday,
          COALESCE(SUM(CASE WHEN type='redeem' THEN qty END), 0) AS redeemedToday
        FROM events WHERE voided_at IS NULL AND created_at >= ?`).get(midnight);
      const all = db.prepare(BALANCE + ' GROUP BY c.id').all().map(toCard);
      return { ...today, cards: all.length, toRedeem: all.reduce((n, c) => n + c.available, 0) };
    },

    // Apple Wallet
    registerDevice(cardId, deviceId, pushToken) {
      const known = db.prepare('SELECT 1 FROM wallet_devices WHERE device_id=? AND card_id=?').get(deviceId, cardId);
      db.prepare(`INSERT INTO wallet_devices (device_id, card_id, push_token) VALUES (?,?,?)
        ON CONFLICT DO UPDATE SET push_token = excluded.push_token`).run(deviceId, cardId, pushToken);
      return !known;
    },
    unregisterDevice: (cardId, deviceId) =>
      db.prepare('DELETE FROM wallet_devices WHERE device_id=? AND card_id=?').run(deviceId, cardId),
    dropPushToken: (token) => db.prepare('DELETE FROM wallet_devices WHERE push_token = ?').run(token),
    pushTokens: (cardId) =>
      db.prepare('SELECT DISTINCT push_token AS t FROM wallet_devices WHERE card_id = ?').all(cardId).map((r) => r.t),
    updatedPasses: (deviceId, since) =>
      db.prepare(`SELECT c.code, c.updated_at AS updatedAt FROM wallet_devices w JOIN cards c ON c.id = w.card_id
        WHERE w.device_id = ? AND c.updated_at > ?`).all(deviceId, Number(since) || 0),
  };
}
