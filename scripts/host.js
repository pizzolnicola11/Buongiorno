// Reimposta l'account host: npm run host -- email@esempio.it [password]
import fs from 'node:fs';
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const { loadConfig } = await import('../src/config.js');
const { openStore } = await import('../src/store.js');
const { getHost, randomPassword, setHost } = await import('../src/auth.js');

const store = openStore(loadConfig().dbPath);
const email = process.argv[2] || getHost(store.db)?.email;
const password = process.argv[3] || randomPassword();
try {
  if (!email) throw new Error('Uso: npm run host -- email@esempio.it [password]');
  await setHost(store.db, email, password);
  console.log(`Host: ${email}\nPassword: ${password}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
store.close();
