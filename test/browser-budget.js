import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn, ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { testSession } from '../server/test-session.js';
import budget from '../server/browser-budget.cjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'director browser '));
try {
  const session = testSession(dir);
  const turn = session.env.DIRECTOR_TEST_TURN;
  assert.throws(() => budget.checkBenchmark(turn, () => 91), /deferred/);
  assert.throws(() => budget.checkBenchmark(turn, () => null), /unknown/);
  budget.checkBenchmark(turn, () => 20);
  const launch = () => {
    const child = new ChildProcess();
    budget.watch(turn, child, () => child.spawn({ file: process.execPath, args: [process.execPath, '-e', 'setInterval(()=>{},1000)'], stdio: 'ignore', windowsHide: true }), 750);
    return child;
  };
  const first = launch();
  assert.throws(launch, /one test browser/);
  const idle = once(first, 'exit', { signal: AbortSignal.timeout(6000) });
  const beat = setInterval(() => process.emit('director:test-active'), 200);
  await delay(1300);
  clearInterval(beat);
  assert.equal(first.exitCode, null);
  assert.equal(first.signalCode, null);
  await idle;
  const next = launch();
  const exited = once(next, 'exit', { signal: AbortSignal.timeout(6000) });
  session.interrupt();
  await exited;
  launch();
  const evidence = await session.finish();
  assert.match(evidence, /91%/);
  assert.match(evidence, /admitted.*20%/);
  assert.throws(launch, /ended/);
  console.log('Duplicate protection, activity, idle timeout, turn cleanup and GPU admission passed.');

  if (process.argv.includes('--chrome')) {
    const active = testSession(dir);
    const guard = fileURLToPath(new URL('../server/guard.cjs', import.meta.url));
    const script = String.raw`const { chromium } = require('playwright');
      (async () => {
        const opts = { channel: 'chrome', headless: true };
        const browser = await chromium.launch(opts);
        const page = await browser.newPage();
        await page.setContent('<h1>Test</h1>');
        await page.screenshot();
        await require('node:assert/strict').rejects(chromium.launch(opts), /one test browser/);
        console.log('ready');
        await new Promise((r) => browser.on('disconnected', r));
      })().catch(e => { console.error(e); process.exit(1); });`;
    const child = spawn(process.execPath, ['--require', guard, '-e', script], {
      env: { ...process.env, ...active.env }, windowsHide: true, stdio: ['ignore','pipe','inherit'], timeout: 20000
    });
    const exit = once(child, 'exit');
    const [msg] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) });
    assert.match(String(msg), /ready/);
    await active.finish();
    assert.equal((await exit)[0], 0);
    console.log('Chrome screenshot, duplicate launch rejection and forced cleanup passed.');
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
