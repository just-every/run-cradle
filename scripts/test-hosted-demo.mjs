import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const { domain } = JSON.parse(await readFile(new URL('../deploy-demo.json', import.meta.url), 'utf8'));
if (!domain.startsWith('test.')) throw new Error('The demo smoke requires the test deployment.');
const origin = `https://demo.${domain}`;
const token = process.env.RER_DEMO_MEASUREMENT_TOKEN;
if (!token) throw new Error('The run-demo environment needs its measurement token.');

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'rer_demo_measure', value: token, url: origin, secure: true, httpOnly: true }]);
  const page = await context.newPage();
  await page.goto(origin);
  const started = page.waitForURL(url => url.origin === origin && (url.pathname === '/app' || url.pathname.startsWith('/app/')), { timeout: 120_000 });
  const start = page.getByRole('button', { name: /start/i }).first();
  const startVisible = start.waitFor({ timeout: 120_000 }).then(() => true);
  if (await Promise.race([started.then(() => false), startVisible])) {
    await Promise.race([started, start.click({ timeout: 120_000 })]);
  }
  await started;
  const [session, health] = await Promise.all([
    page.request.get(`${origin}/api/session`),
    page.request.get(`${origin}/health`),
  ]);
  if (!session.ok() || !health.ok()) {
    throw new Error(`The demo returned session HTTP ${session.status()} and health HTTP ${health.status()}.`);
  }
  console.log('Cradle test demo session started and is healthy.');
} finally {
  await browser.close();
}
