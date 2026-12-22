// node shot.mjs <url> <out.png> [--show-all]  (runs in the Playwright image; see driver.sh shot)
import { createRequire } from 'module';
const { chromium } = createRequire('/opt/pw/')('playwright');
const [url, out, extra] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
const errors = []; page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
await page.goto(url, { waitUntil: 'networkidle' });
if (await page.$('#model')) {   // settings page: wait for the model list and any running check
  await page.waitForFunction(() => document.querySelectorAll('#model option').length > 1, null, { timeout: 60000 });
  await page.waitForFunction(() => !/Checking|Testing/.test(document.getElementById('modelHint').innerText), null, { timeout: 150000 });
  if (extra === '--show-all' && await page.$('#showAll')) { await page.click('#showAll'); await page.waitForTimeout(1500); }
  const opts = await page.$$eval('#model option', (o) => o.map((x) => x.textContent));
  console.log(`models shown: ${opts.length}\n  ${opts.join('\n  ')}`);
  console.log('hint:', (await page.innerText('#modelHint')).replace(/\s+/g, ' '));
} else console.log('text:', (await page.innerText('body')).replace(/\s+/g, ' ').slice(0, 300));
await page.screenshot({ path: out, fullPage: true });
console.log('title:', await page.title(), '| screenshot:', out, '| errors:', JSON.stringify(errors));
await browser.close();
