// SPDX-License-Identifier: MIT
// TIN-5385: the product's deadlines on the real clock. The order of events
// around them is proven under virtual time in the other files. These cases
// prove that the deadline also passes in real time, and that no longer budget
// replaces it. Each bound grows by the time this process itself lost to the
// scheduler, measured in the same run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TargetLane, nativeFactory } from '../lib/broker/server.mjs';
import { hostOnlyProfile, hostSequence } from './host-mock.mjs';

const TICK_MS = 10;

/** Run `work` and return its time and the time its process did not get. A
 * timer that comes late by some milliseconds shows that they were lost. */
async function measured(work) {
  const started = performance.now();
  let last = started, lost = 0;
  const sample = () => {
    const now = performance.now();
    lost += Math.max(0, now - last - TICK_MS);
    last = now;
  };
  const sampler = setInterval(sample, TICK_MS);
  try { await work(); }
  finally { clearInterval(sampler); }
  sample();
  return { elapsed: last - started, lost };
}

function assertWithin({ elapsed, lost }, atLeast, below) {
  assert.ok(elapsed >= atLeast - 1, `the deadline came early, after ${elapsed} ms`);
  assert.ok(elapsed < below + lost, `the deadline came after ${elapsed} ms, with ${lost} ms lost to the scheduler`);
}

const never = () => new Promise(() => {});

test('a failed operation gives an unanswered release half its own budget in real time', async () => {
  const lane = new TargetLane({}, async () => ({
    async execute() { throw new Error('Synthetic uncertain operation'); },
    release: never, async close() {},
  }));
  lane.acquire('owner');
  // A fresh default grace would last 2000 ms.
  assertWithin(await measured(() => assert.rejects(lane.execute([{ action: 'wait' }], { timeoutMs: 200 }),
    error => error.code === 'release_unconfirmed')), 100, 200);
});

test('lane close stops waiting for a stalled tail at its deadline in real time', async () => {
  const lane = new TargetLane({});
  lane.tail = never();
  assertWithin(await measured(() => assert.rejects(lane.close({ timeoutMs: 200 }),
    error => error.code === 'release_unconfirmed')), 200, 400);
});

test('the Host activity ends after its idle period in real time', async () => {
  let capturedAt, released;
  const ended = new Promise(resolve => { released = resolve; });
  const hosts = hostSequence({ capabilities: ['capture_scope'], alter(request, response) {
    if (request.action === 'capture') capturedAt = performance.now();
    if (request.action === 'release_activity') released(performance.now());
    return response;
  } });
  const executor = await nativeFactory(hostOnlyProfile(), { hostSpawn: hosts.spawnImpl, hostActivityIdleMs: 200 });
  try {
    await executor.execute([{ action: 'screenshot' }]);
    const wait = await measured(() => ended);
    // The period begins after the capture and before the end of the call, so
    // it is measured from the first for the minimum and from the second for the maximum.
    assert.ok(await ended - capturedAt >= 199, 'the activity ended early');
    assertWithin(wait, 0, 400);
  } finally { await executor.close(); }
});
