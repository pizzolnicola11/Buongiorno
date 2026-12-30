// Rigenera icone e immagini del pass in public/img. Serve Playwright con Chromium; i PNG sono già nel repo.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pizzaSvg, sliceIcon } from '../public/pizza.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = new URL('../public/img/', import.meta.url);
fs.mkdirSync(new URL('pass/', out), { recursive: true });
const font = fs.readFileSync(new URL('../public/fonts/anybody.woff2', import.meta.url)).toString('base64');
const browser = await chromium.launch();

async function shot(name, width, height, scale, html, transparent = false) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.setContent(`<style>@font-face{font-family:Anybody;src:url(data:font/woff2;base64,${font});font-weight:100 900;font-stretch:50% 150%}
    body{margin:0;width:${width}px;height:${height}px;display:grid;place-items:center;overflow:hidden;${transparent ? '' : 'background:#12523A'}}svg{display:block}</style>${html}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL(name, out).pathname, omitBackground: transparent });
  await page.close();
}

const icon = (size) => sliceIcon().replace('<svg ', `<svg width="${size * 0.8}" height="${size * 0.8}" `);
for (const size of [180, 192, 512]) await shot(`icon-${size}.png`, size, size, 1, icon(size));
for (const scale of [1, 2, 3]) {
  const suffix = scale === 1 ? '' : `@${scale}x`;
  await shot(`pass/icon${suffix}.png`, 29, 29, scale, icon(29));
  await shot(`pass/logo${suffix}.png`, 136, 50, scale,
    '<div style="font:900 15px/50px Anybody;font-stretch:150%;letter-spacing:-.02em;color:#fff;width:136px">Pizzalonga</div>', true);
  for (let n = 0; n <= 10; n++) {
    await shot(`pass/strip-${n}${suffix}.png`, 375, 144, scale,
      pizzaSvg(n, { label: false }).replace('<svg ', '<svg width="345" height="96" '));
  }
}
await browser.close();
