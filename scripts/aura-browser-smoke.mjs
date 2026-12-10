#!/usr/bin/env node
// Browser-level verification of the private-preview journey, against the real web console.
//
// The HTTP smoke proves the API contract; this proves the surface an operator actually uses: a
// person creates an account, computes a finance brief, approves it, and the approval is still
// there — chained and verifiable — after the page reloads.
//
//   node scripts/aura-browser-smoke.mjs --web-url http://localhost:3000 \
//     --api-url http://localhost:4000 --screenshot-dir ./aura-evidence
//
// Requires `playwright` resolvable from the working directory (CI installs it as test tooling) and
// a Chromium build (`npx playwright install chromium`). On a host that already has Chrome, pass
// `--channel chrome` instead of downloading a browser.
//
// Registration must be open on the target deployment, or pass AURA_E2E_EMAIL / AURA_E2E_PASSWORD for
// an existing operator.
//
// Prints a JSON summary and exits non-zero on the first failed assertion.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PASSWORD = 'correct-horse-battery';
const TIMEOUT = 60_000;

function parseArgs(argv) {
  const args = {
    webUrl: 'http://localhost:3000',
    apiUrl: 'http://localhost:4000',
    screenshotDir: '',
    channel: '',
  };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--web-url') args.webUrl = value;
    else if (flag === '--api-url') args.apiUrl = value;
    else if (flag === '--screenshot-dir') args.screenshotDir = value;
    else if (flag === '--channel') args.channel = value;
    else throw new Error(`unknown argument ${flag}`);
  }
  return {
    ...args,
    webUrl: args.webUrl.replace(/\/$/, ''),
    apiUrl: args.apiUrl.replace(/\/$/, ''),
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

async function waitForText(page, text) {
  const locator = page.getByText(text, { exact: false }).first();
  await locator.waitFor({ state: 'visible', timeout: TIMEOUT });
  return locator;
}

// The console is a single client component, so every step is a real fetch from the page to the API
// followed by React state: waiting on the rendered outcome is what makes this end-to-end rather
// than another API test.
async function signUp(page, webUrl, email) {
  const response = await page.goto(webUrl, { waitUntil: 'domcontentloaded' });
  assert(response !== null && response.status() < 400, `the console loads (${response?.status()})`);
  await waitForText(page, 'Aura Platform · Private preview');

  const createFirst = page.getByRole('button', { name: 'Create the first account' });
  const canRegister = (await createFirst.count()) > 0;
  if (canRegister) {
    await createFirst.click();
    await page.getByLabel('Display name').fill('Preview Operator');
  } else {
    assert(
      Boolean(process.env.AURA_E2E_EMAIL),
      'registration is closed; pass AURA_E2E_EMAIL/AURA_E2E_PASSWORD for an existing operator',
    );
  }
  await page.getByLabel('Email').fill(process.env.AURA_E2E_EMAIL ?? email);
  await page.getByLabel('Password').fill(process.env.AURA_E2E_PASSWORD ?? PASSWORD);
  await page.getByRole('button', { name: canRegister ? 'Create account' : 'Sign in' }).click();

  await waitForText(page, 'Aura Platform · Governed Preview');
  return canRegister;
}

async function computeBrief(page) {
  await page.getByRole('button', { name: 'Compute & persist brief' }).click();
  // Either outcome is a pass: a fresh persist, or the deterministic replay of identical inputs.
  const status = page.getByText(/Brief persisted to the evidence ledger|Identical inputs found/);
  await status.first().waitFor({ state: 'visible', timeout: TIMEOUT });

  await waitForText(page, 'Matched: 2');
  await waitForText(page, 'calculation aura.finance/1.0.0');

  const briefId = (await page.locator('code').first().textContent())?.trim() ?? '';
  assert(/^[0-9a-f]{64}$/.test(briefId), `the console shows a 64-hex brief id (got ${briefId})`);
  assert((await page.locator('tbody tr').count()) > 0, 'the brief shows figures with source rows');
  return briefId;
}

async function approveBrief(page) {
  await page.getByRole('button', { name: 'Approve brief' }).click();
  await waitForText(page, 'Approval recorded by the authenticated user.');
  await waitForText(page, 'approval chain verified');

  const entries = page.locator('ol li');
  await entries.first().waitFor({ state: 'visible', timeout: TIMEOUT });
  const text = (await entries.first().innerText()).toLowerCase();
  assert(text.includes('approved'), `approval history records the decision (got ${text})`);
  return entries.count();
}

async function verifyAfterReload(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  // A reload is a new document: the only thing that can restore the session is the stored token
  // plus a live /v1/auth/me, so this also proves the session is real, not component state.
  await waitForText(page, 'Aura Platform · Governed Preview');
  assert(
    (await page.getByRole('button', { name: 'Sign out' }).count()) === 1,
    'the console restores the signed-in session after reload',
  );

  await page.getByRole('button', { name: 'Load briefs' }).click();
  await waitForText(page, 'approval chain verified');
  const entries = page.locator('ol li');
  const text = (await entries.first().innerText()).toLowerCase();
  assert(text.includes('approved'), 'the approval survives the reload');
  return entries.count();
}

// The console and the runner may spell loopback differently (`localhost` in the compiled API base,
// `127.0.0.1` in a runner flag). Any other origin difference is still a genuine mismatch.
function normalizeOrigin(origin) {
  const url = new URL(origin);
  const loopback = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${loopback.has(url.hostname) ? 'loopback' : url.hostname.toLowerCase()}:${port}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = {
    scenario: 'operator signs up, persists a finance brief, approves it, reloads',
    webUrl: args.webUrl,
    apiUrl: args.apiUrl,
    checks: {},
    pageErrors: [],
  };

  let browser;
  let page;
  try {
    if (args.screenshotDir) await mkdir(args.screenshotDir, { recursive: true });

    browser = await chromium.launch({
      headless: true,
      ...(args.channel ? { channel: args.channel } : {}),
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    page = await context.newPage();
    page.on('pageerror', (error) => summary.pageErrors.push(error.message));

    // The console's API base is compiled in (`NEXT_PUBLIC_AURA_API_URL`), so `--api-url` cannot
    // redirect it at runtime. Record where the page really sends its calls: a mismatch against the
    // URL that was asked for is a build/deploy error, not a flaky test.
    const calledOrigins = new Set();
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/v1/')) calledOrigins.add(url.origin);
    });

    const email = `preview-e2e-${Date.now().toString(36)}@aura.example`;
    summary.checks.registered = await signUp(page, args.webUrl, email);

    const expectedOrigin = normalizeOrigin(args.apiUrl);
    const called = [...calledOrigins].map(normalizeOrigin);
    assert(calledOrigins.size > 0, 'the console called the API at all');
    assert(
      called.length === 1 && called[0] === expectedOrigin,
      `the console calls ${[...calledOrigins].join(', ')} but --api-url is ${args.apiUrl}; ` +
        `rebuild it with NEXT_PUBLIC_AURA_API_URL=${args.apiUrl}`,
    );
    summary.calledApiOrigins = [...calledOrigins];
    summary.operator = { email: process.env.AURA_E2E_EMAIL ?? email };

    // The header prints "{email} · {tenant}/{workspace} · {role}": the scope came from the
    // membership the server resolved for this session, not from anything the page sent.
    const scope = await page.locator('header span').first().textContent().catch(() => null);
    if (scope) summary.operator.scope = scope.trim();

    const briefId = await computeBrief(page);
    summary.brief = { briefId, persistedThroughConsole: true };

    if (args.screenshotDir) {
      await page.screenshot({ path: join(args.screenshotDir, 'browser-brief.png'), fullPage: true });
    }

    summary.checks.approvalEntries = await approveBrief(page);

    if (args.screenshotDir) {
      await page.screenshot({ path: join(args.screenshotDir, 'browser-approved.png'), fullPage: true });
    }

    summary.checks.entriesAfterReload = await verifyAfterReload(page);
    summary.checks.chainValidAfterReload = true;

    if (args.screenshotDir) {
      await page.screenshot({ path: join(args.screenshotDir, 'browser-after-reload.png'), fullPage: true });
    }

    assert(summary.pageErrors.length === 0, `the console raised no page errors (${summary.pageErrors.join('; ')})`);
    summary.ok = true;
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    summary.ok = false;
    summary.error = error instanceof Error ? error.message : String(error);
    if (page && args.screenshotDir) {
      await page
        .screenshot({ path: join(args.screenshotDir, 'browser-failure.png'), fullPage: true })
        .catch(() => {});
    }
    console.error(JSON.stringify(summary, null, 2));
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
  }
}

main();
