#!/usr/bin/env node
// Runs the private-preview stack on a Docker-less host and verifies it end to end.
//
// This is the local twin of `.github/workflows/aura-compose.yml`. It starts the compiled API on an
// embedded PostgreSQL directory (same migrations, same code paths) and the built web console, then
// runs the HTTP smoke twice around an API restart and, when Playwright is available, the browser
// journey. Nothing touches your `HERMES_HOME` or the repository: state and screenshots go to a temp
// workspace that is printed at the end.
//
//   pnpm --filter "@aura/api..." run build
//   pnpm --filter @aura/web... run build
//   node scripts/aura-local-stack.mjs [--api-port 4000] [--web-port 3000]
//        [--channel chrome] [--evidence-dir DIR] [--keep]
//
// The console compiles its API base in (`NEXT_PUBLIC_AURA_API_URL`, default http://localhost:4000),
// so `--api-port` must be the port the console was built against — 4000 unless you rebuilt it. The
// browser leg fails with an explicit message when the page calls a different origin.
//
// Playwright is optional and resolved relative to this script (i.e. a repository node_modules
// install); if it is missing the browser leg is skipped and the HTTP legs still run. `--channel chrome` uses an installed Chrome instead of a
// downloaded Chromium build.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const API_ENTRY = join(REPO, 'apps', 'api', 'dist', 'main.js');
const WEB_ROOT = join(REPO, 'apps', 'web');
const WEB_STANDALONE = join(WEB_ROOT, '.next', 'standalone', 'apps', 'web');

function parseArgs(argv) {
  const args = {
    apiPort: 4000,
    webPort: 3000,
    channel: '',
    evidenceDir: '',
    keep: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--keep') {
      args.keep = true;
      continue;
    }
    const value = argv[++i];
    if (flag === '--api-port') args.apiPort = Number(value);
    else if (flag === '--web-port') args.webPort = Number(value);
    else if (flag === '--channel') args.channel = value;
    else if (flag === '--evidence-dir') args.evidenceDir = value;
    else throw new Error(`unknown argument ${flag}`);
  }
  return args;
}

function spawnChild(command, argv, options) {
  const child = spawn(command, argv, { stdio: ['ignore', 'ignore', 'pipe'], ...options });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  return child;
}

async function waitFor(url, label, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not become ready at ${url}`);
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 5000))]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 500));
}

async function runScript(argv, label) {
  const child = spawn(process.execPath, argv, { cwd: REPO, stdio: 'inherit' });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${label} failed with exit code ${code}`);
}

function hasPlaywright() {
  try {
    return Boolean(import.meta.resolve('playwright'));
  } catch {
    return false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(API_ENTRY)) throw new Error(`missing ${API_ENTRY}; run: pnpm --filter "@aura/api..." run build`);
  if (!existsSync(join(WEB_STANDALONE, 'server.js'))) {
    throw new Error(`missing ${WEB_STANDALONE}/server.js; run: pnpm --filter @aura/web... run build`);
  }

  const workspace = args.evidenceDir ? resolve(args.evidenceDir) : await mkdtemp(join(tmpdir(), 'aura-local-'));
  const state = join(workspace, 'state.json');
  const apiUrl = `http://127.0.0.1:${args.apiPort}`;
  const webUrl = `http://localhost:${args.webPort}`;

  // `output: standalone` ships the server without the browser assets; the web image copies them in
  // and so must this runner, or the console renders and never hydrates.
  await cp(join(WEB_ROOT, '.next', 'static'), join(WEB_STANDALONE, '.next', 'static'), {
    recursive: true,
    force: true,
  });
  if (existsSync(join(WEB_ROOT, 'public'))) {
    await cp(join(WEB_ROOT, 'public'), join(WEB_STANDALONE, 'public'), { recursive: true, force: true });
  }

  const apiEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(args.apiPort),
    AURA_SESSION_SECRET: process.env.AURA_SESSION_SECRET ?? 'local-stack-session-secret-0123456789abcdef',
    AURA_PGLITE_DIR: join(workspace, 'data'),
    AURA_ALLOW_REGISTRATION: '1',
    AURA_TEST_MODEL_ROUTE: '1',
    AURA_CORS_ORIGINS: `http://localhost:${args.webPort},http://127.0.0.1:${args.webPort}`,
    AURA_API_TOKEN: '',
    DATABASE_URL: '',
  };

  let api;
  let web;
  const startApi = () => {
    api = spawnChild(process.execPath, [API_ENTRY], { cwd: REPO, env: apiEnv });
    return waitFor(`${apiUrl}/v1/health`, 'API');
  };

  try {
    await startApi();
    web = spawnChild(process.execPath, ['server.js'], {
      cwd: WEB_STANDALONE,
      env: { ...process.env, NODE_ENV: 'production', PORT: String(args.webPort), HOSTNAME: '127.0.0.1' },
    });
    await waitFor(`${webUrl}/`, 'web console');

    await runScript(
      ['scripts/aura-http-smoke.mjs', '--base-url', apiUrl, '--phase', 'pre', '--state', state, '--expect-storage', 'pglite'],
      'HTTP pre phase',
    );

    if (hasPlaywright()) {
      const browserArgs = [
        'scripts/aura-browser-smoke.mjs',
        '--web-url',
        webUrl,
        '--api-url',
        apiUrl,
        '--screenshot-dir',
        workspace,
      ];
      if (args.channel) browserArgs.push('--channel', args.channel);
      await runScript(browserArgs, 'browser journey');
    } else {
      console.log('playwright is not resolvable from here; skipping the browser journey');
    }

    await stop(api);
    await startApi();
    await runScript(
      ['scripts/aura-http-smoke.mjs', '--base-url', apiUrl, '--phase', 'post', '--state', state, '--expect-storage', 'pglite'],
      'HTTP post phase',
    );

    console.log(`local stack verified; evidence kept in ${workspace}`);
  } finally {
    await stop(web);
    await stop(api);
    if (!args.keep && !args.evidenceDir) {
      await rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
