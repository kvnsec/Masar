'use strict';
// Records docs/screenshots/route-preview.gif (demo-mode route preview + obstacle detour).
// Needs Playwright and ffmpeg.   node tools/make-demo-gif.cjs
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'masar-gif-'));
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 })).newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  
  let n = 0;
  const frame = async (count, gap) => {
    for (let i = 0; i < count; i += 1) {
      // Crop to the map card's real content (the card itself is stretched by the grid row).
      const clip = await page.evaluate(() => {
        const a = document.querySelector('.map-panel').getBoundingClientRect();
        const b = document.querySelector('.map-footnote').getBoundingClientRect();
        return { x: a.x + scrollX, y: a.y + scrollY, width: a.width, height: b.bottom + 16 - a.y };
      });
      await page.screenshot({ path: path.join(dir, `f${String(n++).padStart(3, '0')}.png`), clip, fullPage: true });
      await sleep(gap);
    }
  };
  await page.click('.destination-card:has-text("Library")');
  await frame(4, 150);
  await page.click('#preview-ride');
  await frame(22, 190);
  await page.click('#simulate-obstacle');
  await frame(10, 200);
  await browser.close(); server.close();
  const out = path.join(root, 'docs', 'screenshots', 'route-preview.gif');
  const run = spawnSync('ffmpeg', ['-y', '-framerate', '6', '-i', path.join(dir, 'f%03d.png'), '-vf', 'fps=6,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse', out], { stdio: 'ignore' });
  if (run.status !== 0) throw new Error('ffmpeg failed');
  console.log('wrote', out, (fs.statSync(out).size / 1024).toFixed(0) + ' KB');
})();
