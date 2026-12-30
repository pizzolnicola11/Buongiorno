// La pizza lunga: dieci tranci, uno per timbro. Usata dall'app e dalle immagini del pass Wallet.
const W = 68, H = 200, GAP = 4, N = 10;
export const PIZZA_SIZE = { width: N * W + (N - 1) * GAP, height: H };

// Fuori dal bordo della pizza solo i due tranci di testa sono arrotondati.
function shape(i, inset = 0) {
  const x = i * (W + GAP), r = 44 - inset;
  const l = x + (i === 0 ? inset : 0), t = inset, b = H - inset;
  const e = x + W - (i === N - 1 ? inset : 0);
  if (i === 0) return `M${e} ${t}H${l + r}Q${l} ${t} ${l} ${t + r}V${b - r}Q${l} ${b} ${l + r} ${b}H${e}Z`;
  if (i === N - 1) return `M${l} ${t}H${e - r}Q${e} ${t} ${e} ${t + r}V${b - r}Q${e} ${b} ${e - r} ${b}H${l}Z`;
  return `M${l} ${t}H${e}V${b}H${l}Z`;
}

// [x, y, rx, ry, rotazione] della mozzarella e [x, y, rotazione] del basilico, relativi al trancio
const TOPPINGS = [
  { m: [[44, 58, 15, 11, 20], [36, 128, 17, 12, -25]], b: [[44, 94, 30]] },
  { m: [[24, 84, 16, 12, -15], [46, 150, 13, 10, 30]], b: [[42, 44, -40]] },
  { m: [[42, 50, 16, 11, 10], [28, 112, 14, 12, 40]], b: [[40, 154, 60]] },
  { m: [[26, 46, 13, 10, -30], [40, 138, 17, 12, 15]], b: [[34, 88, -20]] },
  { m: [[40, 78, 17, 12, 25], [24, 154, 13, 9, -10]], b: [[26, 40, 70]] },
];

function slice(i) {
  const x = i * (W + GAP);
  const top = TOPPINGS[(i * 3) % 5];
  const flip = i >= 5 ? ` transform="translate(${2 * x + W - (i === N - 1 ? 7 : 0)} 0) scale(-1 1)"` : i === 0 ? ' transform="translate(5 0)"' : '';
  return `<path d="${shape(i)}" fill="#E9A94F"/><path d="${shape(i, 9)}" fill="#F3C878"/><path d="${shape(i, 17)}" fill="#D3301A"/><g${flip}>` +
    top.m.map(([a, b, rx, ry, r]) => `<ellipse cx="${x + a}" cy="${b}" rx="${rx}" ry="${ry}" transform="rotate(${r} ${x + a} ${b})" fill="#FFF8E8"/>`).join('') +
    top.b.map(([a, b, r]) => `<g transform="translate(${x + a} ${b}) rotate(${r})"><path d="M-17 0Q0 -15 17 0Q0 15 -17 0Z" fill="#2F8F3E"/><path d="M-13 0H13" stroke="#1B6A2B" stroke-width="2"/></g>`).join('') +
    '</g>';
}

/** @param filled tranci timbrati  @param fresh quanti, tra gli ultimi, sono appena arrivati */
export function pizzaSvg(filled, { fresh = 0, empty = 'rgba(255,255,255,.13)', label = true } = {}) {
  let body = '';
  for (let i = 0; i < N; i++) {
    body += i < filled
      ? `<g class="slice${i >= filled - fresh ? ' fresh' : ''}" style="--i:${i - (filled - fresh)}">${slice(i)}</g>`
      : `<path d="${shape(i)}" fill="${empty}"/>`;
  }
  const aria = label ? `role="img" aria-label="${filled} timbri su ${N}"` : 'aria-hidden="true"';
  return `<svg class="pizza" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PIZZA_SIZE.width} ${H}" ${aria}>${body}</svg>`;
}

export function sliceIcon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${3 * (W + GAP) + W / 2 - 110} -10 220 220">${slice(3)}</svg>`;
}
