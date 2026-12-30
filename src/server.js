import fs from 'node:fs';
if (fs.existsSync('.env')) process.loadEnvFile('.env');

const { loadConfig } = await import('./config.js');
const { openStore } = await import('./store.js');
const { createApp } = await import('./app.js');
const { getHost, randomPassword, setHost } = await import('./auth.js');

const config = loadConfig();
const store = openStore(config.dbPath);

if (!getHost(store.db)) {
  const email = config.hostEmail || 'host@pizzalonga.local';
  const password = config.hostPassword || randomPassword();
  await setHost(store.db, email, password);
  console.log(`Account host creato: ${email}`);
  if (!config.hostPassword) console.log(`Password provvisoria: ${password}`);
}
console.log(config.wallet ? 'Apple Wallet: attivo' : `Apple Wallet: non attivo, manca ${config.walletMissing.join(', ')}`);

const server = createApp(store, config).listen(config.port, (err) => {
  if (err) throw err;
  console.log(`Pizzalonga su ${config.baseUrl} (host: ${config.baseUrl}/host)`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => { store.close(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
