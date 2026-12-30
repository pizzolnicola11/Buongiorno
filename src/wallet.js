import fs from 'node:fs';
import http2 from 'node:http2';
import crypto from 'node:crypto';
import express from 'express';
import { PKPass } from 'passkit-generator';
import { GOAL } from './config.js';

const IMG = new URL('../public/img/pass/', import.meta.url);
const image = (name) => fs.readFileSync(new URL(name, IMG));

function passJson(card, config) {
  const ready = card.available;
  const missing = GOAL - card.slices;
  return {
    formatVersion: 1,
    passTypeIdentifier: config.wallet.passTypeId,
    teamIdentifier: config.wallet.teamId,
    organizationName: 'Pizzalonga',
    description: 'Tessera fedeltà Pizzalonga',
    serialNumber: card.code,
    webServiceURL: `${config.baseUrl}/wallet`,
    authenticationToken: card.token,
    voided: card.blocked,
    sharingProhibited: true,
    backgroundColor: 'rgb(18,82,58)',
    foregroundColor: 'rgb(255,255,255)',
    labelColor: 'rgb(190,222,190)',
    barcodes: [{ format: 'PKBarcodeFormatQR', message: card.code, messageEncoding: 'iso-8859-1', altText: card.code }],
    storeCard: {
      headerFields: [{
        key: 'stamps', label: 'Timbri', value: `${card.slices}/${GOAL}`, changeMessage: 'Timbri sulla tessera: %@',
      }],
      secondaryFields: [
        { key: 'name', label: 'Cliente', value: card.name },
        {
          key: 'reward', label: 'Margherite in omaggio', textAlignment: 'PKTextAlignmentRight',
          value: ready ? `${ready} ${ready === 1 ? 'pronta' : 'pronte'}` : missing === 1 ? 'manca 1 pizza' : `mancano ${missing} pizze`,
          ...(ready && { changeMessage: 'Margherita in omaggio: %@. Mostra la tessera in cassa.' }),
        },
      ],
      backFields: [
        { key: 'rules', label: 'Come funziona', value: `Un timbro per ogni pizza. Ogni ${GOAL} timbri hai una pizza margherita gratis.` },
        { key: 'redeemed', label: 'Margherite già riscosse', value: card.redeemed },
        { key: 'link', label: 'La tua tessera online', value: `${config.baseUrl}/c/${card.token}` },
      ],
    },
  };
}

export function buildPass(card, config) {
  const files = { 'pass.json': Buffer.from(JSON.stringify(passJson(card, config))) };
  for (const scale of ['', '@2x', '@3x']) {
    files[`icon${scale}.png`] = image(`icon${scale}.png`);
    files[`logo${scale}.png`] = image(`logo${scale}.png`);
    files[`strip${scale}.png`] = image(`strip-${card.slices}${scale}.png`);
  }
  const { cert, key, passphrase, wwdr } = config.wallet;
  return new PKPass(files, { signerCert: cert, signerKey: key, signerKeyPassphrase: passphrase, wwdr }).getAsBuffer();
}

/** Avvisa gli iPhone registrati: il push è vuoto, poi Wallet riscarica il pass da solo. */
export async function notifyDevices(store, card, config) {
  const tokens = config.wallet ? store.pushTokens(card.id) : [];
  if (!tokens.length) return;
  const { cert, key, passphrase, passTypeId, apnsUrl } = config.wallet;
  const client = http2.connect(apnsUrl, { cert, key, passphrase });
  try {
    await new Promise((resolve, reject) => {
      client.once('error', reject);
      client.setTimeout(10_000, () => reject(new Error('APNs non risponde')));
      Promise.all(tokens.map((token) => new Promise((done, fail) => {
        const req = client.request({ ':method': 'POST', ':path': `/3/device/${token}`, 'apns-topic': passTypeId });
        let status;
        let body = '';
        req.on('response', (h) => { status = h[':status']; });
        req.setEncoding('utf8').on('data', (d) => { body += d; });
        req.on('error', fail);
        req.on('end', () => {
          if (status === 410 || body.includes('BadDeviceToken')) store.dropPushToken(token);
          else if (status !== 200) console.error('Push Wallet rifiutato:', status, body);
          done();
        });
        req.end('{}');
      }))).then(resolve, reject);
    });
  } finally {
    client.destroy();
  }
}

export function sendPass(res, card, config) {
  res.set({
    'Content-Type': 'application/vnd.apple.pkpass',
    'Content-Disposition': 'attachment; filename="pizzalonga.pkpass"',
    'Last-Modified': new Date(card.updatedAt).toUTCString(),
  }).send(buildPass(card, config));
}

/** Il web service che Apple Wallet chiama per registrarsi e riscaricare i pass. */
export function walletRouter(store, config) {
  const router = express.Router();

  const authorize = (req, res, next) => {
    let card;
    try { card = store.byCode(req.params.serial); } catch { /* risponde 401 come un token errato */ }
    const given = Buffer.from(String(req.get('authorization') || ''));
    const expected = Buffer.from(`ApplePass ${card?.token}`);
    if (!card || req.params.type !== config.wallet.passTypeId ||
        given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      return res.sendStatus(401);
    }
    req.card = card;
    next();
  };

  router.route('/v1/devices/:device/registrations/:type/:serial')
    .post(authorize, (req, res) => {
      const token = req.body?.pushToken;
      if (!/^[0-9a-f]{32,200}$/i.test(token)) return res.sendStatus(400);
      res.sendStatus(store.registerDevice(req.card.id, req.params.device, token) ? 201 : 200);
    })
    .delete(authorize, (req, res) => {
      store.unregisterDevice(req.card.id, req.params.device);
      res.sendStatus(200);
    });

  router.get('/v1/devices/:device/registrations/:type', (req, res) => {
    const passes = store.updatedPasses(req.params.device, req.query.passesUpdatedSince);
    if (!passes.length) return res.sendStatus(204);
    res.json({
      serialNumbers: passes.map((p) => p.code),
      lastUpdated: String(Math.max(...passes.map((p) => p.updatedAt))),
    });
  });

  router.get('/v1/passes/:type/:serial', authorize, (req, res) => sendPass(res, req.card, config));

  router.post('/v1/log', (req, res) => {
    console.warn('Wallet:', JSON.stringify(req.body?.logs ?? '').slice(0, 1000));
    res.sendStatus(200);
  });
  return router;
}
