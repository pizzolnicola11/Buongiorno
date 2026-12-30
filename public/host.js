import { $, api, esc, plural } from './common.js';
import { pizzaSvg } from './pizza.js';

const view = $('#view');
const h = (path, options) => api('/host' + path, options);
const post = (path, body = {}) => h(path, { method: 'POST', body });
const when = (ms) => new Date(ms).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

let toastTimer;
function toast(message, bad = false) {
  const el = $('.toast');
  el.textContent = message;
  el.classList.toggle('bad', bad);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 6000 : 3000);
}

function fail(err) {
  if (err.status === 401) return loginView();
  toast(err.message, true);
}

function confirmAction(title, text, action) {
  const dialog = $('#confirm');
  $('h2', dialog).textContent = title;
  $('p', dialog).textContent = text;
  $('[value=yes]', dialog).textContent = action;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

/** Invia un form: blocca il pulsante e mostra l'errore accanto ai campi. */
function onSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = $('button:not([type=button])', form);
    const error = $('.error', form);
    error.textContent = '';
    button.disabled = true;
    try {
      await handler(Object.fromEntries(new FormData(form)));
    } catch (err) {
      if (err.status === 401 && form.id !== 'login') loginView();
      else error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
}

// ---------- Accesso ----------
function loginView() {
  stopCamera();
  $('.tabs').hidden = true;
  view.innerHTML = `<div class="view" style="max-width:26rem;margin:auto"><h1>Accedi per timbrare</h1>
    <form id="login">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <p class="error" role="alert"></p><button class="main">Accedi</button>
    </form></div>`;
  onSubmit($('#login'), async (data) => {
    await post('/login', data);
    route();
  });
}

// ---------- Fotocamera ----------
let stream;
let cameraRun = 0;
function stopCamera() {
  cameraRun++;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

const loadJsQR = () => window.jsQR ? Promise.resolve() : new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = '/vendor/jsqr.js';
  script.onload = resolve;
  script.onerror = () => reject(new Error('Lettore QR non caricato. Riprova.'));
  document.head.append(script);
});

async function startCamera(box) {
  stopCamera();
  const run = cameraRun;
  if (!navigator.mediaDevices) return toast('La fotocamera funziona solo su https. Scrivi il codice a mano.', true);
  try {
    await loadJsQR();
    const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    if (run !== cameraRun) return media.getTracks().forEach((t) => t.stop());
    stream = media;
  } catch (err) {
    const denied = err.name === 'NotAllowedError';
    return toast(denied ? 'Consenti la fotocamera nelle impostazioni del browser, o scrivi il codice a mano.'
      : err.name === 'NotFoundError' ? 'Nessuna fotocamera trovata. Scrivi il codice a mano.' : err.message, true);
  }
  const video = document.createElement('video');
  video.playsInline = true;
  video.muted = true;
  video.srcObject = stream;
  box.replaceChildren(video);
  box.classList.add('on');
  await video.play().catch(() => {});
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let rejected;
  const scan = () => {
    if (run !== cameraRun) return;
    if (video.videoWidth) {
      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = video.videoWidth * scale;
      canvas.height = video.videoHeight * scale;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const text = window.jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })?.data;
      if (/^PL-[2-9A-Z]{8}$/.test(text)) {
        navigator.vibrate?.(60);
        location.hash = '#/tessera/' + text;
        return;
      }
      if (text && text !== rejected) {
        rejected = text;
        toast('Questo codice non è una tessera Pizzalonga.', true);
      }
    }
    setTimeout(scan, 120);
  };
  scan();
}

// ---------- Elenchi ----------
const cardItem = (c) => `<li><a class="item" href="#/tessera/${esc(c.code)}">
  <span><strong>${esc(c.name)}</strong><small>${esc(c.phone)}</small></span>
  <span>${c.blocked ? 'Bloccata' : `${c.slices}/${c.goal}`}${c.available ? `<small class="ready">${plural(c.available, 'margherita', 'margherite')} da dare</small>` : ''}</span></a></li>`;

const eventTitle = (e) => e.type === 'redeem' ? 'Margherita riscossa'
  : e.qty > 0 ? `+${plural(e.qty, 'timbro', 'timbri')}` : `−${plural(-e.qty, 'timbro', 'timbri')}`;

const eventItem = (e, withName) => `<li class="item ${e.voidedAt ? 'voided' : ''}">
  <span><strong>${eventTitle(e)}</strong>
  <small>${withName ? `<a href="#/tessera/${esc(e.code)}">${esc(e.name)}</a>, ` : ''}${when(e.createdAt)}</small>
  ${e.note ? `<small>${esc(e.note)}</small>` : ''}</span>
  ${e.voidedAt ? '<small>Annullato</small>' : `<button class="text" data-void="${e.id}">Annulla</button>`}</li>`;

function onVoid(root, done) {
  root.addEventListener('click', async (e) => {
    const id = e.target.dataset?.void;
    if (!id) return;
    if (!(await confirmAction('Annullare il movimento?', 'Il saldo della tessera torna com’era prima. Il movimento resta nel registro come annullato.', 'Annulla movimento'))) return;
    try {
      const card = await post(`/events/${id}/void`);
      toast('Movimento annullato');
      done(card);
    } catch (err) { fail(err); }
  });
}

// ---------- Timbra ----------
async function scanView() {
  const s = await h('/stats');
  return () => {
    view.innerHTML = `<div class="view">
      <div class="camera"><div><p style="margin-bottom:1rem">Inquadra il codice sulla tessera del cliente</p><button type="button">Accendi la fotocamera</button></div></div>
      <form id="code"><label>Oppure cerca per codice, nome o telefono
        <span class="row"><input class="grow" name="q" autocomplete="off" required style="width:auto"><button class="main">Cerca</button></span></label>
        <p class="error" role="alert"></p></form>
      <ul class="list" id="found" hidden></ul>
      <dl class="stats">
        <div><dt>Timbri oggi</dt><dd>${s.stampsToday}</dd></div><div><dt>Riscosse oggi</dt><dd>${s.redeemedToday}</dd></div>
        <div><dt>Da riscuotere</dt><dd>${s.toRedeem}</dd></div><div><dt>Clienti</dt><dd>${s.cards}</dd></div>
      </dl></div>`;
    const box = $('.camera');
    $('button', box).onclick = () => startCamera(box);
    onSubmit($('#code'), async ({ q }) => {
      const cards = await h('/cards?q=' + encodeURIComponent(q));
      if (cards.length === 1) { location.hash = '#/tessera/' + cards[0].code; return; }
      $('#found').hidden = !cards.length;
      $('#found').innerHTML = cards.map(cardItem).join('');
      if (!cards.length) throw new Error('Nessuna tessera trovata. Controlla il codice o cerca il nome.');
    });
  };
}

// ---------- Clienti ----------
async function customersView() {
  const cards = await h('/cards');
  return () => {
    view.innerHTML = `<div class="view"><h1>Clienti</h1>
      <details><summary>Nuovo cliente</summary><form id="new">
        <label>Nome<input name="name" required minlength="2" maxlength="60" autocomplete="off"></label>
        <label>Telefono<input name="phone" type="tel" required autocomplete="off"></label>
        <p class="error" role="alert"></p><button class="main">Crea tessera</button></form></details>
      <label>Cerca<input id="q" type="search" autocomplete="off"></label>
      <ul class="list" id="cards"></ul></div>`;
    const show = (list, q) => {
      $('#cards').innerHTML = list.map(cardItem).join('') ||
        `<li class="item"><span>${q ? 'Nessun cliente trovato.' : 'Ancora nessun cliente. Crea la prima tessera qui sopra.'}</span></li>`;
    };
    show(cards);
    let seq = 0;
    $('#q').oninput = async (e) => {
      const mine = ++seq;
      const q = e.target.value;
      try {
        const list = await h('/cards?q=' + encodeURIComponent(q));
        if (mine === seq && $('#cards')) show(list, q);
      } catch (err) { fail(err); }
    };
    onSubmit($('#new'), async (data) => {
      const card = await post('/cards', data);
      toast('Tessera creata');
      location.hash = '#/tessera/' + card.code;
    });
  };
}

// ---------- Tessera ----------
async function cardView(code) {
  const card = await h('/cards/' + encodeURIComponent(code));
  return () => renderCard(card);
}

function renderCard(c, before) {
  const fresh = before && c.total > before.total ? Math.min(c.slices, c.total - before.total) : 0;
  view.innerHTML = `<div class="view">
    <section class="card">
      <div class="card-top"><h1>${esc(c.name)}</h1><span class="count">${c.slices}/${c.goal}</span></div>
      ${pizzaSvg(c.slices, { fresh })}
    </section>
    ${c.blocked ? '<p class="error">Tessera bloccata: non può ricevere timbri né riscuotere.</p>' : ''}
    ${c.available ? `<button class="reward" id="redeem" ${c.blocked ? 'disabled' : ''}>Riscuoti margherita (${plural(c.available, 'pronta', 'pronte')})</button>` : ''}
    <div class="stepper">
      <button id="less" aria-label="Un timbro in meno">−</button>
      <button id="stamp" class="main" ${c.blocked ? 'disabled' : ''}></button>
      <button id="more" aria-label="Un timbro in più">+</button>
    </div>
    <section><h2>Movimenti</h2><ul class="list" id="events" style="margin-top:.75rem">${
      c.events.map((e) => eventItem(e)).join('') || '<li class="item"><span>Ancora nessun timbro.</span></li>'}</ul></section>
    <div>
      <details><summary>Mostra la tessera al cliente</summary><div class="qrs">
        <figure><div class="qr">${c.linkQr}</div><figcaption>Da inquadrare con il telefono del cliente per aprire la sua tessera. <a href="${esc(c.link)}" target="_blank" rel="noopener">Apri qui</a></figcaption></figure>
        <figure><div class="qr">${c.codeQr}</div><figcaption>Codice da timbrare: <span class="code">${esc(c.code)}</span>. Serve anche per «Crea un pass» in Wallet, da iOS 27.</figcaption></figure>
      </div></details>
      <details><summary>Togli timbri</summary><form id="remove">
        <label>Quanti timbri togliere<input name="qty" type="number" inputmode="numeric" min="1" max="50" value="1" required></label>
        <label>Motivo<input name="note" maxlength="300"></label>
        <p class="error" role="alert"></p><button class="danger">Togli timbri</button></form></details>
      <details><summary>Dati del cliente</summary><form id="edit">
        <label>Nome<input name="name" value="${esc(c.name)}" required minlength="2" maxlength="60"></label>
        <label>Telefono<input name="phone" type="tel" value="${esc(c.phone)}" required></label>
        <label>Note, visibili solo a te<textarea name="note" rows="2" maxlength="300">${esc(c.note)}</textarea></label>
        <p class="error" role="alert"></p><button class="main">Salva modifiche</button></form></details>
      <details><summary>Blocca o elimina</summary><div>
        <button id="block">${c.blocked ? 'Sblocca tessera' : 'Blocca tessera'}</button>
        <button id="delete" class="danger">Elimina cliente</button></div></details>
    </div></div>`;

  let qty = 1;
  const showQty = () => {
    $('#stamp').textContent = `Aggiungi ${plural(qty, 'timbro', 'timbri')}`;
    $('#less').disabled = qty === 1;
    $('#more').disabled = qty === 50;
  };
  showQty();
  $('#less').onclick = () => { qty--; showQty(); };
  $('#more').onclick = () => { qty++; showQty(); };

  // Un solo id per schermata: se la rete cade e riprovi, l'operazione non raddoppia.
  const ids = {};
  const send = async (type, amount, note) => {
    const key = `${type}:${amount}:${note ?? ''}`;
    ids[key] ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    return post(`/cards/${c.code}/events`, { type, qty: amount, note, requestId: ids[key] });
  };
  const click = (sel, action) => {
    const button = $(sel);
    if (!button) return;
    button.onclick = async () => {
      button.disabled = true;
      try { await action(); } catch (err) { button.disabled = false; fail(err); }
    };
  };

  click('#stamp', async () => {
    const next = await send('stamp', qty);
    toast(next.available > c.available ? 'Tessera completa: margherita in omaggio!' : `Aggiunti ${plural(qty, 'timbro', 'timbri')}`.replace('Aggiunti 1', 'Aggiunto 1'));
    renderCard(next, c);
  });
  click('#redeem', async () => {
    const next = await send('redeem', 1);
    toast('Margherita riscossa');
    renderCard(next, c);
  });
  onVoid($('#events'), (next) => renderCard(next, c));
  onSubmit($('#remove'), async ({ qty: n, note }) => {
    const next = await send('stamp', -Number(n), note);
    toast('Timbri tolti');
    renderCard(next, c);
  });
  onSubmit($('#edit'), async (data) => {
    const next = await h('/cards/' + c.code, { method: 'PATCH', body: data });
    toast('Modifiche salvate');
    renderCard(next, c);
  });
  click('#block', async () => {
    const next = await h('/cards/' + c.code, { method: 'PATCH', body: { blocked: !c.blocked } });
    toast(next.blocked ? 'Tessera bloccata' : 'Tessera sbloccata');
    renderCard(next, c);
  });
  click('#delete', async () => {
    const yes = await confirmAction(`Eliminare ${c.name}?`, 'Tessera, timbri e movimenti vengono cancellati per sempre.', 'Elimina cliente');
    if (!yes) { $('#delete').disabled = false; return; }
    await h('/cards/' + c.code, { method: 'DELETE' });
    toast('Cliente eliminato');
    location.hash = '#/clienti';
  });
}

// ---------- Movimenti ----------
async function eventsView() {
  const first = await h('/events');
  return () => {
    view.innerHTML = `<div class="view"><div class="row between"><h1>Movimenti</h1><a class="button" href="/api/host/movimenti.csv" download>Scarica CSV</a></div>
      <ul class="list" id="events"></ul><button id="older" hidden>Mostra i precedenti</button></div>`;
    let last;
    const add = (events) => {
      $('#events').insertAdjacentHTML('beforeend', events.map((e) => eventItem(e, true)).join(''));
      last = events.at(-1)?.id;
      $('#older').hidden = events.length < 50;
    };
    add(first);
    if (!first.length) $('#events').innerHTML = '<li class="item"><span>Qui compariranno timbri e riscossioni.</span></li>';
    $('#older').onclick = () => h('/events?before=' + last).then(add, fail);
    onVoid($('#events'), route);
  };
}

// ---------- Account ----------
async function accountView() {
  const me = await h('/me');
  return () => {
    view.innerHTML = `<div class="view"><div><h1>Account</h1><p class="muted">${esc(me.email)}</p></div>
      <p>Apple Wallet: ${me.wallet ? 'attivo' : 'non ancora attivo, mancano i certificati Apple (vedi README)'}.</p>
      <form id="password"><h2>Cambia password</h2>
        <label>Password attuale<input name="current" type="password" autocomplete="current-password" required></label>
        <label>Nuova password, almeno 10 caratteri<input name="next" type="password" autocomplete="new-password" minlength="10" required></label>
        <p class="error" role="alert"></p><button class="main">Cambia password</button></form>
      <button id="logout">Esci</button></div>`;
    onSubmit($('#password'), async (data) => {
      await post('/password', data);
      $('#password').reset();
      toast('Password cambiata');
    });
    $('#logout').onclick = () => post('/logout').then(loginView, fail);
  };
}

// ---------- Navigazione ----------
let navigation = 0;
async function route() {
  const mine = ++navigation;
  stopCamera();
  const [, section = '', id] = location.hash.split('/');
  const load = { '': scanView, clienti: customersView, tessera: () => cardView(decodeURIComponent(id || '')), movimenti: eventsView, account: accountView }[section] || scanView;
  try {
    const render = await load();
    if (mine !== navigation) return;
    $('.tabs').hidden = false;
    for (const a of document.querySelectorAll('.tabs a')) {
      const active = a.hash === '#/' + (section === 'tessera' ? 'clienti' : section);
      active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
    }
    render();
    scrollTo(0, 0);
  } catch (err) {
    if (mine !== navigation) return;
    if (err.status !== 401) view.innerHTML = `<div class="view"><p>${esc(err.message)}</p><a class="button" href="#/">Torna a Timbra</a></div>`;
    else loginView();
  }
}
addEventListener('hashchange', route);
route();
