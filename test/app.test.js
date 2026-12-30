import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http2 from 'node:http2';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { openStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { setHost } from '../src/auth.js';

const PASSWORD = 'password-di-prova';

async function start(t, env = {}) {
  const store = openStore(':memory:');
  await setHost(store.db, 'host@test.it', PASSWORD);
  const server = createApp(store, loadConfig({ BASE_URL: 'http://test.local', ...env })).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); server.closeAllConnections(); store.close(); });
  const base = `http://localhost:${server.address().port}`;
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method, headers: { ...(body && { 'Content-Type': 'application/json' }), cookie, ...headers },
      body: body && JSON.stringify(body),
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    const buffer = Buffer.from(await res.arrayBuffer());
    let json;
    try { json = JSON.parse(buffer); } catch { /* non è JSON */ }
    return { status: res.status, headers: res.headers, buffer, json };
  };
  const login = () => call('POST', '/api/host/login', { email: 'Host@test.it', password: PASSWORD });
  return { store, call, login };
}

const newCard = (store, phone = '333 1234567') => store.createCard({ name: 'Anna Rossi', phone });
const stamp = (store, card, qty) => store.addEvent(card.code, { type: 'stamp', qty });
const redeem = (store, card) => store.addEvent(card.code, { type: 'redeem' });
const status = (code) => (err) => err.status === code;

test('il decimo timbro sblocca una sola margherita e la riscossione svuota la tessera', () => {
  const store = openStore(':memory:');
  let c = newCard(store);
  for (let i = 1; i <= 9; i++) c = stamp(store, c, 1);
  assert.deepEqual([c.slices, c.available], [9, 0]);
  assert.throws(() => redeem(store, c), status(409));
  c = stamp(store, c, 1);
  assert.deepEqual([c.slices, c.available], [10, 1]);
  c = redeem(store, c);
  assert.deepEqual([c.slices, c.available, c.redeemed], [0, 0, 1]);
  assert.throws(() => redeem(store, c), status(409));
});

test('i timbri oltre il decimo valgono per la tessera successiva', () => {
  const store = openStore(':memory:');
  const c = stamp(store, newCard(store), 23);
  assert.deepEqual([c.slices, c.available], [3, 2]);
  assert.deepEqual([redeem(store, c).slices, redeem(store, c).available], [3, 0]);
});

test('non si tolgono timbri già usati per un premio; annullata la riscossione, sì', () => {
  const store = openStore(':memory:');
  let c = redeem(store, stamp(store, newCard(store), 10));
  const [redeemed, stamped] = store.cardEvents(c.id);
  assert.throws(() => stamp(store, c, -1), status(409));
  assert.throws(() => store.voidEvent(stamped.id), status(409));
  assert.equal(store.voidEvent(redeemed.id).available, 1);
  assert.equal(store.voidEvent(redeemed.id).available, 1, 'annullare due volte non cambia nulla');
  c = store.voidEvent(stamped.id);
  assert.deepEqual([c.total, c.available], [0, 0]);
  assert.throws(() => stamp(store, c, -1), status(409));
});

test('la stessa richiesta ripetuta timbra una volta sola', () => {
  const store = openStore(':memory:');
  const c = newCard(store);
  const event = { type: 'stamp', qty: 1, requestId: 'abc' };
  store.addEvent(c.code, event);
  assert.equal(store.addEvent(c.code, event).total, 1);
});

test('quantità non valide e tessere bloccate vengono rifiutate', () => {
  const store = openStore(':memory:');
  const c = newCard(store);
  for (const qty of [0, 1.5, 51, '3', NaN]) assert.throws(() => stamp(store, c, qty), status(400));
  store.updateCard(c.code, { blocked: true });
  assert.throws(() => stamp(store, c, 1), status(409));
});

test('un telefono ha una sola tessera, anche se scritto diversamente', () => {
  const store = openStore(':memory:');
  newCard(store, '+39 333-1234567');
  assert.throws(() => newCard(store, '0039 333 123 4567'), status(409));
  assert.throws(() => newCard(store, 'ciao'), status(400));
});

test('la ricerca trova per nome, telefono e codice senza falsi positivi', () => {
  const store = openStore(':memory:');
  const a = newCard(store);
  store.createCard({ name: 'Bruno', phone: '3472345678' });
  for (const q of ['anna', '333 123', a.code.toLowerCase()]) {
    assert.deepEqual(store.listCards(q).map((c) => c.code), [a.code], q);
  }
  assert.equal(store.listCards('%').length, 0);
});

test('le operazioni host richiedono l’accesso; il cliente vede solo la sua tessera', async (t) => {
  const { store, call, login } = await start(t);
  const { json } = await call('POST', '/api/signup', { name: 'Anna', phone: '3331234567' });
  const card = store.byToken(json.token);
  for (const [m, u] of [
    ['GET', '/api/host/cards'], ['POST', `/api/host/cards/${card.code}/events`], ['DELETE', `/api/host/cards/${card.code}`],
    ['POST', '/api/host/events/1/void'], ['GET', '/api/host/movimenti.csv'], ['POST', '/api/host/password'],
  ]) assert.equal((await call(m, u, m === 'POST' ? { type: 'stamp' } : undefined)).status, 401, u);

  const seen = (await call('GET', `/api/card/${json.token}`)).json;
  assert.equal(seen.phone, undefined);
  assert.equal(seen.note, undefined);
  assert.equal((await call('GET', `/api/card/${card.code}`)).status, 404, 'il codice QR non apre la tessera');

  assert.equal((await call('POST', '/api/host/login', { email: 'host@test.it', password: 'sbagliata' })).status, 401);
  const session = await login();
  assert.match(session.headers.get('set-cookie'), /HttpOnly.*SameSite=Strict/);
  const stamped = await call('POST', `/api/host/cards/${card.code}/events`, { type: 'stamp', qty: 10 });
  assert.equal(stamped.json.available, 1);
  assert.deepEqual((await call('GET', '/api/host/stats')).json, { stampsToday: 10, redeemedToday: 0, cards: 1, toRedeem: 1 });
  await call('POST', '/api/host/logout', {});
  assert.equal((await call('GET', '/api/host/me')).status, 401);
});

test('cambio password: chiude le altre sessioni e invalida la vecchia', async (t) => {
  const { call, login } = await start(t);
  const old = (await login()).headers.get('set-cookie').split(';')[0];
  await login();
  assert.equal((await call('POST', '/api/host/password', { current: 'no', next: 'nuova-password' })).status, 400);
  assert.equal((await call('POST', '/api/host/password', { current: PASSWORD, next: 'nuova-password' })).status, 200);
  assert.equal((await call('GET', '/api/host/me')).status, 200);
  assert.equal((await call('GET', '/api/host/me', undefined, { cookie: old })).status, 401);
  assert.equal((await login()).status, 401);
});

test('il CSV neutralizza le formule', async (t) => {
  const { store, call, login } = await start(t);
  stamp(store, store.createCard({ name: '=1+1', phone: '3331234567' }), 1);
  await login();
  assert.match((await call('GET', '/api/host/movimenti.csv')).buffer.toString(), /"'=1\+1"/);
});

test('senza certificati il pass non è disponibile', async (t) => {
  const { store, call } = await start(t);
  const c = newCard(store);
  assert.equal((await call('GET', `/api/card/${c.token}`)).json.wallet, false);
  assert.equal((await call('GET', `/c/${c.token}/pizzalonga.pkpass`)).status, 503);
});

test('Apple Wallet: pass firmato, registrazione, push e aggiornamento', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const ssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-subj', '/CN=CA di prova', '-days', '2');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'csr.pem', '-subj', '/CN=Pass di prova');
  ssl('x509', '-req', '-in', 'csr.pem', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'cert.pem', '-days', '2');

  const pushes = [];
  const gone = 'b'.repeat(64);
  const apns = http2.createServer((req, res) => {
    pushes.push([req.url, req.headers['apns-topic']]);
    res.writeHead(req.url.endsWith(gone) ? 410 : 200).end();
  }).listen(0);
  await new Promise((r) => apns.once('listening', r));
  t.after(() => apns.close());

  const type = 'pass.it.test.pizzalonga';
  const { store, call, login } = await start(t, {
    APPLE_PASS_TYPE_ID: type, APPLE_TEAM_ID: 'TEAM123456', APPLE_WWDR: `${dir}/ca.pem`,
    APPLE_SIGNER_CERT: `${dir}/cert.pem`, APPLE_SIGNER_KEY: `${dir}/key.pem`, APNS_URL: `http://localhost:${apns.address().port}`,
  });
  const c = stamp(store, newCard(store), 3);

  const readPass = (buffer) => {
    const out = fs.mkdtempSync(path.join(dir, 'pass-'));
    fs.writeFileSync(`${out}/p.zip`, buffer);
    execFileSync('unzip', ['-q', 'p.zip'], { cwd: out });
    ssl('smime', '-verify', '-binary', '-inform', 'DER', '-in', `${out}/signature`, '-content', `${out}/manifest.json`,
      '-CAfile', 'ca.pem', '-purpose', 'any');
    return { files: fs.readdirSync(out), pass: JSON.parse(fs.readFileSync(`${out}/pass.json`)) };
  };
  const res = await call('GET', `/c/${c.token}/pizzalonga.pkpass`);
  assert.equal(res.headers.get('content-type'), 'application/vnd.apple.pkpass');
  const { files, pass } = readPass(res.buffer);
  for (const f of ['icon@2x.png', 'icon@3x.png', 'logo@2x.png', 'strip@2x.png', 'strip@3x.png']) assert.ok(files.includes(f), f);
  assert.equal(pass.storeCard.headerFields[0].value, '3/10');
  assert.equal(pass.barcodes[0].message, c.code);

  const auth = { authorization: `ApplePass ${pass.authenticationToken}` };
  const reg = (device) => `/wallet/v1/devices/${device}/registrations/${type}`;
  assert.equal((await call('POST', `${reg('d1')}/${c.code}`, { pushToken: 'a'.repeat(64) })).status, 401);
  assert.equal((await call('POST', `${reg('d1')}/${c.code}`, { pushToken: 'a'.repeat(64) }, auth)).status, 201);
  assert.equal((await call('POST', `${reg('d1')}/${c.code}`, { pushToken: 'a'.repeat(64) }, auth)).status, 200);
  assert.equal((await call('POST', `${reg('d2')}/${c.code}`, { pushToken: gone }, auth)).status, 201);

  const first = (await call('GET', reg('d1'))).json;
  assert.deepEqual(first.serialNumbers, [c.code]);
  assert.equal((await call('GET', `${reg('d1')}?passesUpdatedSince=${first.lastUpdated}`)).status, 204);

  await login();
  await call('POST', `/api/host/cards/${c.code}/events`, { type: 'stamp', qty: 7 });
  for (let i = 0; i < 50 && store.pushTokens(c.id).length > 1; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(pushes.map((p) => p[0]).sort(), [`/3/device/${'a'.repeat(64)}`, `/3/device/${gone}`]);
  assert.equal(pushes[0][1], type);
  assert.equal(store.pushTokens(c.id).length, 1, 'il dispositivo scaduto viene rimosso');

  assert.equal((await call('GET', `${reg('d1')}?passesUpdatedSince=${first.lastUpdated}`)).status, 200);
  const updated = readPass((await call('GET', `/wallet/v1/passes/${type}/${c.code}`, undefined, auth)).buffer).pass;
  assert.equal(updated.storeCard.headerFields[0].value, '10/10');
  assert.equal(updated.storeCard.secondaryFields[1].value, '1 pronta');
  assert.equal((await call('DELETE', `${reg('d1')}/${c.code}`, undefined, auth)).status, 200);
  assert.equal((await call('GET', reg('d1'))).status, 204);
});
