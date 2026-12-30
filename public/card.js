import { $, api, esc, plural } from './common.js';
import { pizzaSvg } from './pizza.js';

const token = location.pathname.split('/')[2];
const manifest = document.createElement('link');
manifest.rel = 'manifest';
manifest.href = `/c/${token}/manifest.webmanifest`;
document.head.append(manifest);

let last;

function status(c) {
  if (c.blocked) return ['Tessera sospesa', 'Chiedi in cassa per riattivarla.'];
  if (c.available) {
    const title = c.available === 1 ? 'La tua margherita è pronta' : `Hai ${c.available} margherite pronte`;
    return [title, 'Mostra il codice in cassa per riscuotere.'];
  }
  const left = c.goal - c.slices;
  return [
    left === 1 ? 'Manca una pizza alla margherita' : `Mancano ${left} pizze alla margherita`,
    'Mostra il codice in cassa a ogni pizza.',
  ];
}

function render(c) {
  const fresh = last && c.slices > last.slices ? c.slices - last.slices : 0;
  const [title, text] = status(c);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#app').innerHTML = `
    <section class="card ${c.available ? 'ready' : ''}">
      <div class="card-top"><span class="wordmark">Pizzalonga</span><span class="count">${c.slices}/${c.goal}</span></div>
      ${pizzaSvg(c.slices, { fresh })}
      <div class="card-status" role="status"><h1>${title}</h1><p class="muted">${text}</p></div>
      <div class="card-code"><div class="qr">${c.qr}</div><span class="code">${esc(c.code)}</span><span>${esc(c.name)}</span></div>
    </section>
    <section class="save">
      ${c.wallet ? `<a class="button apple" href="/c/${token}/pizzalonga.pkpass">Aggiungi ad Apple Wallet</a>` : ''}
      ${standalone ? '' : `<div><h2>Tienila sulla schermata Home</h2>
        <ol class="steps"><li>In Safari tocca Condividi.</li><li>Scegli «Aggiungi alla schermata Home».</li></ol></div>`}
      ${c.redeemed ? `<p class="muted">Finora hai riscosso ${plural(c.redeemed, 'margherita', 'margherite')}.</p>` : ''}
    </section>`;
}

async function refresh() {
  try {
    const card = await api('/card/' + token);
    if (JSON.stringify(card) !== JSON.stringify(last)) {
      render(card);
      last = card;
      localStorage.setItem('pl_card', token);
    }
  } catch (err) {
    if (err.status === 404) {
      if (localStorage.getItem('pl_card') === token) localStorage.removeItem('pl_card');
      last = null;
      $('#app').innerHTML = `<h1>Questa tessera non esiste più</h1><p>Creane una nuova, o chiedi in cassa.</p><a class="button main" href="/">Crea la tessera</a>`;
      return;
    }
    if (!last) $('#app').innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
  setTimeout(tick, 4000);
}

// In sottofondo non interroga il server; riparte quando la tessera torna visibile.
function tick() {
  if (document.visibilityState === 'visible') refresh();
  else document.addEventListener('visibilitychange', tick, { once: true });
}
refresh();
