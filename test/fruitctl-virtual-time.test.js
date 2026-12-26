// SPDX-License-Identifier: MIT
// TIN-5385: the virtual clock of test/support/virtual-time.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { deflateSync, inflate } from 'node:zlib';
import { virtualTime } from './support/virtual-time.mjs';

const realNow = performance.now;
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a process that gets no CPU cannot lose a race against a timer', async t => {
  virtualTime(t);
  const events = [];
  const deadline = later(30).then(() => events.push('deadline'));
  for (let step = 0; step < 3; step++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    await new Promise(resolve => setImmediate(resolve));
  }
  events.push('work');
  await deadline;
  assert.deepEqual(events, ['work', 'deadline']);
});

test('timers fire at their own time, and the clock of a jump passes them all at once', async t => {
  const clock = virtualTime(t);
  const started = clock.now(), fired = [];
  for (const ms of [50, 10, 30]) setTimeout(() => fired.push([ms, performance.now() - started]), ms);
  await clock.sleep(20);
  assert.deepEqual(fired, [[10, 10]]);
  clock.jump(100);
  await clock.sleep(5);
  assert.deepEqual(fired, [[10, 10], [30, 121], [50, 121]]);
});

test('a held clock moves only when the test says so', async t => {
  const clock = virtualTime(t, { held: true });
  let fired = 0;
  setTimeout(() => { fired++; }, 5);
  await clock.advance(4);
  assert.equal(fired, 0);
  await clock.advance(1);
  assert.equal(fired, 1);
});

test('the clock waits for file requests and for an image on a worker thread', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'virtual-time-'));
  t.after(() => fs.rm(directory, { recursive: true }));
  const packed = deflateSync(Buffer.alloc(8 << 20));
  const clock = virtualTime(t);
  const started = clock.now();
  for (let index = 0; index < 5; index++) await fs.writeFile(path.join(directory, 'file'), Buffer.alloc(1 << 20));
  await new Promise((resolve, reject) => inflate(packed, error => error ? reject(error) : resolve()));
  assert.ok(clock.now() - started <= 5, `${clock.now() - started} ms passed`);
});

test('a test that waits for what never comes fails at the limit', async () => {
  const module = new URL('./support/virtual-time.mjs', import.meta.url).href;
  const source = `import test from 'node:test'; import { virtualTime } from ${JSON.stringify(module)};
    test('stuck', async t => { virtualTime(t, { limitMs: 50 }); await new Promise(() => {}); });
    test('next', () => {});`;
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const [error, stdout] = await new Promise(resolve => execFile(process.execPath,
    ['--test-reporter=tap', '--input-type=module', '-e', source], { env }, (...result) => resolve(result)));
  assert.equal(error?.code, 1);
  assert.match(stdout, /not ok 1 - stuck/);
  assert.match(stdout, /still waits after 50 ms of virtual time/);
  assert.match(stdout, /ok 2 - next/);
});

test('the real clock is back after each test', () => {
  assert.equal(performance.now, realNow);
});
