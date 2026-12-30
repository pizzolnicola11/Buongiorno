import { fileURLToPath } from 'node:url';
import express from 'express';
import QRCode from 'qrcode';
import { AppError } from './store.js';
import { createAuth, rateLimit } from './auth.js';
import { notifyDevices, sendPass, walletRouter } from './wallet.js';

const file = (p) => fileURLToPath(new URL('../' + p, import.meta.url));
const qr = (text) => QRCode.toString(text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });

export function createApp(store, config) {
  const app = express();
  const auth = createAuth(store.db, { secure: config.baseUrl.startsWith('https:') });
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });
  app.use(express.json({ limit: '20kb' }));

  const changed = (card) => {
    notifyDevices(store, card, config).catch((err) => console.error('Push Wallet non riuscito:', err.message));
  };

  // Pagine
  const page = (name) => (req, res) => res.sendFile(file(`public/${name}.html`));
  app.get('/', page('index'));
  app.get('/c/:token', page('card'));
  app.get('/host', page('host'));
  app.get('/healthz', (req, res) => res.send('ok'));
  app.get('/vendor/jsqr.js', (req, res) => res.sendFile(file('node_modules/jsqr/dist/jsQR.js')));
  app.use(express.static(file('public'), { index: false }));

  // Cliente
  app.use(['/api', '/c'], (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.post('/api/signup', rateLimit(60, 3600_000), (req, res) => {
    const { name, phone } = req.body ?? {};
    res.status(201).json({ token: store.createCard({ name, phone }).token });
  });
  app.get('/api/card/:token', async (req, res) => {
    const c = store.byToken(req.params.token);
    res.json({
      name: c.name, code: c.code, slices: c.slices, goal: c.goal, available: c.available,
      redeemed: c.redeemed, blocked: c.blocked, wallet: !!config.wallet, qr: await qr(c.code),
    });
  });
  app.get('/c/:token/manifest.webmanifest', (req, res) => {
    const card = store.byToken(req.params.token);
    res.type('application/manifest+json').send({
      name: 'Pizzalonga', short_name: 'Pizzalonga', lang: 'it', display: 'standalone',
      start_url: `/c/${card.token}`, scope: `/c/${card.token}`, background_color: '#F1F6F0', theme_color: '#F1F6F0',
      icons: [192, 512].map((s) => ({ src: `/img/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })),
    });
  });
  app.get('/c/:token/pizzalonga.pkpass', (req, res) => {
    const card = store.byToken(req.params.token);
    if (!config.wallet) throw new AppError(503, 'Apple Wallet non è ancora attivo.');
    sendPass(res, card, config);
  });
  if (config.wallet) app.use('/wallet', walletRouter(store, config));

  // Host
  const host = express.Router();
  host.post('/login', rateLimit(20, 15 * 60_000), async (req, res) => res.json({ email: await auth.login(req, res) }));
  host.use(auth.requireHost);
  host.post('/logout', (req, res) => { auth.logout(req, res); res.json({}); });
  host.post('/password', async (req, res) => { await auth.changePassword(req, res); res.json({}); });
  host.get('/me', (req, res) => res.json({ email: req.hostEmail, wallet: !!config.wallet }));
  host.get('/stats', (req, res) => res.json(store.stats()));
  host.get('/cards', (req, res) => res.json(store.listCards(req.query.q)));

  const detail = async (card) => {
    const link = `${config.baseUrl}/c/${card.token}`;
    return { ...card, link, linkQr: await qr(link), codeQr: await qr(card.code), events: store.cardEvents(card.id) };
  };
  host.post('/cards', async (req, res) => res.status(201).json(await detail(store.createCard(req.body ?? {}))));
  host.route('/cards/:code')
    .get(async (req, res) => res.json(await detail(store.byCode(req.params.code))))
    .patch(async (req, res) => {
      const card = store.updateCard(req.params.code, req.body ?? {});
      changed(card);
      res.json(await detail(card));
    })
    .delete((req, res) => { store.deleteCard(req.params.code); res.json({}); });
  host.post('/cards/:code/events', async (req, res) => {
    const card = store.addEvent(req.params.code, req.body ?? {});
    changed(card);
    res.json(await detail(card));
  });
  host.post('/events/:id/void', async (req, res) => {
    const card = store.voidEvent(req.params.id);
    changed(card);
    res.json(await detail(card));
  });
  host.get('/events', (req, res) => res.json(store.listEvents(req.query.before)));
  host.get('/movimenti.csv', (req, res) => {
    // L'apostrofo impedisce a Excel di eseguire come formula un testo scritto da un cliente.
    const cell = (v) => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
    const date = (ms) => (ms ? new Date(ms).toLocaleString('it-IT') : '');
    const rows = store.allEvents().map((e) => [
      cell(date(e.createdAt)), cell(e.name), cell(e.code), cell(e.type === 'stamp' ? 'Timbri' : 'Riscossione'),
      e.qty, cell(e.note), cell(date(e.voidedAt)),
    ].join(';'));
    res.attachment('movimenti-pizzalonga.csv').type('text/csv; charset=utf-8')
      .send('\uFEFF' + ['Data;Cliente;Codice;Operazione;Quantità;Nota;Annullato il', ...rows].join('\r\n'));
  });
  app.use('/api/host', host);

  app.use((req, res) => res.status(404).json({ error: 'Pagina non trovata.' }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    if (status >= 500 && !(err instanceof AppError)) console.error(err);
    const message = err instanceof AppError ? err.message
      : status < 500 ? 'Richiesta non valida.' : 'Errore del server. Riprova.';
    res.status(status).json({ error: message });
  });
  return app;
}
