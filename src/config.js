import fs from 'node:fs';

// "Oggi" nelle statistiche è la giornata italiana, ovunque giri il server.
process.env.TZ ||= 'Europe/Rome';

export const GOAL = 10;
export const REWARD = 'pizza margherita';

function pem(value) {
  if (!value) return null;
  if (value.includes('-----BEGIN')) return value.replace(/\\n/g, '\n');
  return fs.existsSync(value) ? fs.readFileSync(value, 'utf8') : null;
}

export function loadConfig(env = process.env) {
  const port = Number(env.PORT) || 3000;
  const wallet = {
    passTypeId: env.APPLE_PASS_TYPE_ID,
    teamId: env.APPLE_TEAM_ID,
    cert: pem(env.APPLE_SIGNER_CERT),
    key: pem(env.APPLE_SIGNER_KEY),
    passphrase: env.APPLE_SIGNER_KEY_PASSPHRASE || undefined,
    wwdr: pem(env.APPLE_WWDR),
    apnsUrl: env.APNS_URL || 'https://api.push.apple.com',
  };
  const missing = Object.entries({
    APPLE_PASS_TYPE_ID: wallet.passTypeId,
    APPLE_TEAM_ID: wallet.teamId,
    APPLE_SIGNER_CERT: wallet.cert,
    APPLE_SIGNER_KEY: wallet.key,
    APPLE_WWDR: wallet.wwdr,
  }).filter(([, v]) => !v).map(([k]) => k);
  return {
    port,
    baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
    dbPath: env.DB_PATH || './data/pizzalonga.db',
    trustProxy: Number(env.TRUST_PROXY) || 0,
    hostEmail: env.HOST_EMAIL,
    hostPassword: env.HOST_PASSWORD,
    wallet: missing.length ? null : wallet,
    walletMissing: missing,
  };
}
