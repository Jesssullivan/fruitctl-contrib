// SPDX-License-Identifier: MIT
// TIN-5385: virtual time for tests of timers and deadlines. The product reads
// its clock and sets its timers through the global `performance.now` and
// `setTimeout`. This moves both together, one virtual millisecond at a time,
// and only when the work of the last millisecond is done. A slow host makes
// such a test slow. It cannot reorder it.
import { beforeEach } from 'node:test';
import { Inflate } from 'node:zlib';

// Turns of the event loop before each millisecond. Streams, promises and
// microtasks need one. A Unix socket whose two ends are in this process needs
// one per hop, since the kernel hands those bytes over inside the write call.
const TURNS = 6;
const turn = () => new Promise(resolve => setImmediate(resolve));
let running;

/** Install virtual time for the test `t` until it ends.
 *
 * The clock runs by itself. It waits for this process and its file requests.
 * It does not see a child process, which takes real time. For a test with one,
 * `held: true` makes the clock stand still and move only in `advance(ms)`, so
 * the test can first see what the child did and then let time pass.
 *
 * `sleep(ms)` waits that many virtual milliseconds. `jump(ms)` moves the clock
 * alone, as a stalled process does, and the timers it passes fire late. A
 * `setTimeout` imported from `node:timers/promises` stays real. A test that
 * still waits after `limitMs` virtual milliseconds fails. */
export function virtualTime(t, { limitMs = 60000, held = false } = {}) {
  if (running?.read === performance.now) return running.clock;
  const startMs = Math.ceil(performance.now());
  let now = startMs, jumped = 0;
  const read = () => now;
  t.mock.method(performance, 'now', read);
  const installed = performance.now;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // An image is inflated on a worker thread. The clock waits for it.
  const inflating = new Set();
  const transform = Inflate.prototype._transform;
  t.mock.method(Inflate.prototype, '_transform', function (...args) {
    inflating.add(this);
    this.once('close', () => inflating.delete(this));
    return transform.apply(this, args);
  });
  // File requests in flight. FSReqPromise and FSReqCallback are Node's names
  // for them, and CloseReq is the close of a FileHandle.
  const working = () => inflating.size > 0 ||
    process.getActiveResourcesInfo().some(name => name.startsWith('FSReq') || name === 'CloseReq');
  const settle = async () => {
    do for (let index = 0; index < TURNS; index++) await turn();
    while (working());
  };
  const step = () => {
    const passed = 1 + jumped;
    now += 1; jumped = 0;
    t.mock.timers.tick(passed);
  };
  if (!held) {
    void (async () => {
      for (;;) {
        await settle();
        // The runner restores the mocks when the test and its hooks are done.
        if (performance.now !== installed) return;
        if (now - startMs >= limitMs) throw new Error(`The test still waits after ${limitMs} ms of virtual time`);
        step();
      }
    })();
  }
  const clock = {
    now: read,
    jump(ms) { now += ms; jumped += ms; },
    async advance(ms) {
      for (let index = 0; index < ms; index++) { await settle(); step(); }
      await settle();
    },
    sleep: (ms, { signal } = {}) => new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    }),
  };
  running = { read: installed, clock };
  return clock;
}

/** Give every test of `file` a clock that runs by itself. The hook names its
 * file, since `--test-isolation=none` shares one root between files. */
export function virtualTimeInFile(file) {
  beforeEach(t => { if (t.filePath === file) virtualTime(t); });
}
