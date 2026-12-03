'use strict';
// End-to-end test: drives the real page in Chromium against a mock BLE controller.
//   node tests/e2e.test.cjs                 -> assertions only
//   node tests/e2e.test.cjs --screenshots   -> also (re)generates docs/screenshots/*.png
// Needs Playwright (`npm i -D playwright && npx playwright install chromium`); skipped when it is not installed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('SKIP e2e: playwright is not installed.'); process.exit(0); }

const root = path.join(__dirname, '..');
const shotsDir = path.join(root, 'docs', 'screenshots');
const shoot = process.argv.includes('--screenshots');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const mockSource = fs.readFileSync(path.join(__dirname, 'e2e', 'ble-mock.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, base, { pin = '', viewport = { width: 1280, height: 900 }, scale = 1, dialogs = [], promptAnswer = '' } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: 'en-GB' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => { dialogs.push({ type: d.type(), message: d.message() }); d.accept(d.type() === 'prompt' ? promptAnswer : undefined); });
  await page.addInitScript(mockSource);
  await page.goto(base);
  await page.evaluate((p) => window.__mock.configure({ pin: p }), pin);
  return { page, context, errors };
}
const text = (page, sel) => page.locator(sel).innerText();
const waitText = (page, sel, re, timeout = 8000) => page.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).textContent), [sel, re.source], { timeout });
async function shot(page, name, opts = {}) { if (shoot) await page.evaluate(() => window.scrollTo(0, 0)); if (shoot) await page.screenshot({ path: path.join(shotsDir, name), ...opts }); }

(async () => {
  fs.mkdirSync(shotsDir, { recursive: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  let step = 0;
  const ok = (name) => console.log(`  ok   ${String(++step).padStart(2, '0')} ${name}`);

  try {
    /* ---------- 1. demo mode, English ---------- */
    {
      const { page, context, errors } = await open(browser, base, { scale: 1.25 });
      assert.equal(await page.locator('#send-ride').isDisabled(), true);
      await page.click('.destination-card:has-text("Library")');
      assert.match(await text(page, '#route-badge'), /segments/);
      // Regression: STOP during a preview must cancel the in-flight car animation, not just the timer.
      await page.click('#preview-ride');
      await sleep(300);
      await page.click('#stop-car');
      await sleep(1200);
      assert.equal(await text(page, '#position-value'), 'Bay 1', 'car returns to and stays at Bay 1 after STOP');
      await page.click('#preview-ride');
      await sleep(700);
      await shot(page, '01-demo-route-preview.png', { fullPage: true });
      await page.waitForFunction(() => document.getElementById('stop-car').disabled, null, { timeout: 8000 }); // preview ends by itself
      await page.click('#simulate-obstacle');
      assert.equal(await page.locator('#alert-banner').isVisible(), true, 'obstacle raises the alert banner');
      assert.equal(await page.locator('#route-map line[stroke-dasharray]').count(), 1, 'blocked edge drawn dashed');
      await shot(page, '02-demo-obstacle-reroute.png', { fullPage: true });
      ok('demo mode: preview, obstacle simulation, alert banner');

      await page.fill('#destination-input', 'موقف ٢');
      await page.click('#text-search');
      assert.equal(await text(page, '#selected-number'), '2', 'Arabic-Indic digits select Bay 2');
      await page.fill('#destination-input', 'main gate');
      await page.click('#text-search');
      assert.equal(await text(page, '#selected-number'), '1');
      ok('text search: Arabic digits and longest-alias matching');
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }

    /* ---------- 2. Arabic + mobile screenshots ---------- */
    {
      const { page, context, errors } = await open(browser, base, { scale: 1.25 });
      await page.click('.lang-btn[data-lang="ar"]');
      assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
      await page.click('.destination-card >> nth=1');
      await shot(page, '03-arabic-rtl.png', { fullPage: true });
      await context.close();
      const m = await open(browser, base, { scale: 2, viewport: { width: 390, height: 844 } });
      await m.page.click('.destination-card >> nth=3');
      await shot(m.page, '04-mobile.png', { fullPage: true });
      assert.equal(await m.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'no horizontal scroll on phones');
      assert.deepEqual([...errors, ...m.errors], []);
      await m.context.close();
      ok('Arabic RTL layout and phone layout');
    }

    /* ---------- 3. real hardware over BLE ---------- */
    {
      const dialogs = [];
      const { page, context, errors } = await open(browser, base, { scale: 1.25, dialogs });
      await page.click('#mode-real');
      assert.match(dialogs.at(-1).message, /Real hardware mode can move/);
      await page.click('.access-option[data-access="wheelchair"]');
      await page.click('#connect-ble');
      await waitText(page, '#connection-title', /ESP32 connected/);
      await waitText(page, '#connection-detail', /MASAR-CAR/);
      await page.click('.destination-card:has-text("Library")');
      await waitText(page, '#action-hint', /place the vehicle at Bay 1/i);
      assert.equal(await page.locator('#send-ride').isDisabled(), true, 'cannot send while position is unknown');
      assert.equal(await text(page, '#position-value'), 'Unknown');
      await shot(page, '05-real-position-unknown.png', { fullPage: true });
      ok('real mode: PONG, STATUS->LOST locks sending and shows "position unknown"');

      const beats1 = await page.evaluate(() => window.__mock.heartbeats);
      await sleep(1200);
      const beats2 = await page.evaluate(() => window.__mock.heartbeats);
      assert.ok(beats2 - beats1 >= 3, `browser heartbeat ~4/s (got ${beats2 - beats1} in 1.2 s)`);
      ok('browser sends HEARTBEAT every ~250 ms');

      await page.click('#developer-panel summary');
      await page.click('#reset-pose');
      await waitText(page, '#position-value', /Bay 1/);
      await waitText(page, '#action-hint', /Ready to send/i);
      assert.equal(await page.locator('#send-ride').isDisabled(), false);

      await page.click('.destination-card:has-text("Garden")');
      assert.match(await text(page, '#action-hint'), /not step-free/i, 'wheelchair warning on a stop with steps');
      await page.evaluate(() => { window.__mock.obstacleEdges.add('1-2'); });
      await page.click('#send-ride');
      assert.match(dialogs.at(-1).message, /marked as having steps/, 'confirms before sending to a stop with steps');
      await waitText(page, '#alert-banner', /Obstacle/i, 6000);
      await shot(page, '06-real-obstacle-reroute.png', { fullPage: true });
      await waitText(page, '#ride-heading', /Arrived/i, 15000);
      assert.equal(await text(page, '#position-value'), 'Bay 3');
      await shot(page, '07-real-arrived.png', { fullPage: true });
      ok('real mode: step confirmation, obstacle -> BLOCK -> reroute -> ARRIVED');

      await page.click('#clear-blocked');
      assert.ok((await page.evaluate(() => window.__mock.sent)).includes('CLEAR'));
      ok('Clear blocked paths button sends CLEAR');

      await page.evaluate(() => window.__mock.failLink());
      await waitText(page, '#ride-message', /Safety link dropped/);
      assert.equal(await page.locator('#disconnect').isDisabled(), false, 'ERR LINK must not leave a half-disconnected UI');
      await page.click('#disconnect');
      await waitText(page, '#connection-title', /Not connected/);
      assert.equal(await page.locator('#connect-ble').isDisabled(), false);
      ok('ERR LINK keeps the link manageable; Disconnect cleans up');

      await page.click('#connect-ble');
      await waitText(page, '#connection-title', /ESP32 connected/);
      await waitText(page, '#controller-value', /ESP32/);
      await page.evaluate(() => { window.__mock.silent = true; });
      await waitText(page, '#connection-detail', /stopped answering/, 14000);
      assert.equal(await page.locator('#send-ride').isDisabled(), true);
      ok('liveness: silent controller expires readiness and locks movement');
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }

    /* ---------- 4. PIN ---------- */
    {
      const dialogs = [];
      const { page, context } = await open(browser, base, { pin: '4821', promptAnswer: '4821', dialogs });
      await page.click('#connect-ble');
      await waitText(page, '#connection-title', /ESP32 connected/);
      await waitText(page, '#connection-detail', /MASAR-CAR/);
      assert.ok(dialogs.some((d) => d.type === 'prompt' && /PIN/.test(d.message)), 'asks for the PIN');
      assert.ok(!(await page.evaluate(() => window.__mock.sent)).some((l) => l.startsWith('GOTO')));
      assert.ok(!(await text(page, '#log-list')).includes('4821'), 'PIN is never written to the on-screen log');
      await context.close();
      ok('PIN prompt, AUTH handshake, PIN kept out of the log');
    }

    /* ---------- 5. deaf mode ---------- */
    {
      const { page, context } = await open(browser, base);
      await page.click('.access-option[data-access="deaf"]');
      await page.click('.destination-card >> nth=1');
      await page.click('#simulate-obstacle');
      assert.equal(await page.evaluate(() => document.body.classList.contains('flash')), true, 'screen flash for deaf passengers');
      await context.close();
      ok('deaf mode: visual flash + banner on danger events');
    }
    console.log('\nE2E tests passed.');
  } catch (error) {
    console.error('\nE2E FAILED:', error.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
