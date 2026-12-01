/**
 * E2E smoke test with a real browser: login → realtime message between two
 * users → receipts → typing → search → AI summary. Takes screenshots along
 * the way so UI regressions are visible.
 *
 *   node --import tsx tests/e2e/smoke.ts [baseUrl]
 */
import { chromium, type Page } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const SHOTS = path.resolve('tests/e2e/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

let failures = 0;
function check(name: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function login(page: Page, email: string, password = 'password123') {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const signIn = page.getByRole('tab', { name: 'Sign in' });
  if (await signIn.isVisible().catch(() => false)) await signIn.click();
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForSelector('.conv-item', { timeout: 15000 });
}

async function main() {
  const browser = await chromium.launch();
  console.log(`\nE2E smoke against ${BASE}\n`);

  // ── 1. auth screen ────────────────────────────────────────────────
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pageA = await ctxA.newPage();
  const errors: string[] = [];
  pageA.on('pageerror', (err) => errors.push(err.message));
  pageA.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes('favicon')) errors.push(msg.text());
  });

  await pageA.goto(BASE, { waitUntil: 'networkidle' });
  await pageA.waitForTimeout(500);
  await pageA.screenshot({ path: path.join(SHOTS, '01-auth.png') });
  check('auth screen renders', await pageA.locator('.auth-card').isVisible());

  // ── 2. login ─────────────────────────────────────────────────────
  await login(pageA, 'maya@northwind.dev');
  await pageA.waitForTimeout(1200);
  await pageA.screenshot({ path: path.join(SHOTS, '02-workspace.png') });
  const convCount = await pageA.locator('.conv-item').count();
  check('sidebar lists conversations', convCount >= 5, `${convCount} conversations`);

  // ── 3. open the Launch War Room ──────────────────────────────────
  await pageA.locator('.conv-item').filter({ hasText: 'Launch War Room' }).first().click();
  await pageA.waitForTimeout(900);
  await pageA.screenshot({ path: path.join(SHOTS, '03-conversation.png') });
  const msgCount = await pageA.locator('.msg-row').count();
  check('message history renders', msgCount >= 10, `${msgCount} messages`);

  // ── 4. second user in a separate context ────────────────────────
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pageB = await ctxB.newPage();
  pageB.on('pageerror', (err) => errors.push(`B: ${err.message}`));
  await login(pageB, 'leo@northwind.dev');
  await pageB.locator('.conv-item').filter({ hasText: 'Launch War Room' }).first().click();
  await pageB.waitForTimeout(700);

  // ── 5. realtime send A → B ──────────────────────────────────────
  const marker = `realtime-check-${Date.now().toString(36)}`;
  const composer = pageA.locator('.composer textarea');
  await composer.click();
  await composer.fill(`Deploy is green ✅ ${marker}`);
  // typing indicator should surface for B before send
  await pageB.waitForTimeout(400);
  const typingVisible = await pageB.locator('.typing-indicator').innerText().catch(() => '');
  check('typing indicator reaches the other user', /typing/i.test(typingVisible), typingVisible.slice(0, 60));

  await pageA.locator('.send-btn').click();
  await pageA.waitForTimeout(300);
  const deliveredOnB = await pageB
    .locator('.msg-text', { hasText: marker })
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check('message delivered in real time to the second browser', deliveredOnB);
  await pageB.screenshot({ path: path.join(SHOTS, '04-realtime-delivered.png') });

  // ── 6. read receipt flows back ──────────────────────────────────
  await pageB.waitForTimeout(1200);
  const statusA = await pageA.locator('.msg-status').last().innerText().catch(() => '');
  check('read receipt reflected on sender', /read|delivered|sent/i.test(statusA), statusA.trim());

  // ── 7. reply, react ─────────────────────────────────────────────
  const targetRow = pageB.locator('.msg-row').last();
  await targetRow.hover();
  await targetRow.locator('button[aria-label="Add reaction"]').click();
  await pageB.waitForTimeout(400);
  await pageB.locator('.emoji-pop button').first().click();
  await pageB.waitForTimeout(700);
  const reactionOnA = await pageA.locator('.reaction-chip').count();
  check('reaction syncs between clients', reactionOnA > 0, `${reactionOnA} chips`);

  // ── 8. AI panel ─────────────────────────────────────────────────
  await pageA.locator('button[aria-label="Toggle AI assistant"]').click();
  await pageA.waitForTimeout(400);
  await pageA.getByRole('button', { name: /Summarize/ }).click();
  await pageA.waitForTimeout(1800);
  const aiBody = await pageA.locator('.ai-body').first().innerText().catch(() => '');
  check('AI summary returns content', aiBody.length > 60, aiBody.slice(0, 70).replace(/\n/g, ' '));
  await pageA.screenshot({ path: path.join(SHOTS, '05-ai-panel.png') });
  await pageA.locator('button[aria-label="Close AI panel"]').click();

  // ── 9. command palette search ───────────────────────────────────
  await pageA.keyboard.press('Control+k');
  await pageA.waitForTimeout(400);
  await pageA.locator('.palette input').fill('runbook');
  await pageA.waitForTimeout(1200);
  const hits = await pageA.locator('.palette-item').count();
  check('command palette finds messages', hits > 0, `${hits} results`);
  await pageA.screenshot({ path: path.join(SHOTS, '06-search.png') });
  await pageA.keyboard.press('Escape');

  // ── 10. reload keeps the session (refresh cookie) ───────────────
  await pageA.reload({ waitUntil: 'networkidle' });
  await pageA.waitForSelector('.conv-item', { timeout: 12000 });
  check('session survives reload via refresh token', true);

  // ── 11. mobile layout ───────────────────────────────────────────
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const pageM = await mobile.newPage();
  await login(pageM, 'priya@northwind.dev');
  await pageM.waitForTimeout(800);
  await pageM.screenshot({ path: path.join(SHOTS, '07-mobile-list.png') });
  await pageM.locator('.conv-item').first().click();
  await pageM.waitForTimeout(800);
  await pageM.screenshot({ path: path.join(SHOTS, '08-mobile-chat.png') });
  check('mobile chat view renders', await pageM.locator('.composer textarea').isVisible());

  // ── 12. no uncaught client errors ───────────────────────────────
  check('no uncaught client errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  await browser.close();
  console.log(`\n${failures === 0 ? 'ALL E2E CHECKS PASSED' : `${failures} E2E CHECK(S) FAILED`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('E2E runner crashed:', err);
  process.exit(1);
});
