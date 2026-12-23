// SPDX-License-Identifier: MIT
// The `just ci` recipe is the offline Linux gate while GitHub Actions is off.
// It must name every suite that can run with no Mac and no network, and it must
// put the stub ssh first on PATH so no test reaches the real ssh binary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const stub = path.join(root, 'test/support/stub-bin/ssh');

function recipeBody(justfile, name) {
  const lines = justfile.split('\n');
  const start = lines.findIndex(line => new RegExp(`^${name}(\\s[^:]*)?:`).test(line));
  if (start === -1) return null;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && !/^\s/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

// The recipe body without blank lines and shell comments, so a commented-out
// suite line does not count as run.
function ciCommands() {
  const body = recipeBody(fs.readFileSync(path.join(root, 'justfile'), 'utf8'), 'ci');
  if (body === null) return null;
  return body.split('\n').map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#')).join('\n');
}

test('the ci recipe runs the offline job', () => {
  const body = ciCommands();
  assert.ok(body, 'justfile has no ci recipe');
  assert.match(body, /^set -euo pipefail$/m, 'ci recipe does not stop on the first failed suite');
  for (const command of [
    'sh scripts/test-offline.sh "$node"',
    'scripts/release/test_native_input.py',
    'scripts/release/test_release.py',
    'scripts/release/test_native_release.py',
    'scripts/build-docs.mjs --check',
  ]) {
    assert.ok(body.includes(command), `ci recipe does not run ${command}`);
  }
  assert.ok(body.includes('export PATH="{{justfile_directory()}}/test/support/stub-bin:$PATH"'),
    'ci recipe does not put the stub ssh from this checkout first on PATH');
  assert.match(body, /echo [^\n]*stub ssh/, 'ci recipe does not say it uses the stub ssh');
  // A PATH stub cannot catch a spawn of /usr/bin/ssh by absolute path.
  assert.doesNotMatch(body, /no test reaches the real ssh/,
    'ci recipe claims more than a PATH stub can prove');
});

test('the ci recipe checks whitespace in the commits, not only the tree', () => {
  const body = ciCommands();
  assert.ok(body, 'justfile has no ci recipe');
  // A bare `git diff --check` reads only uncommitted changes, so on a clean
  // head it checks nothing the branch committed.
  assert.match(body, /git diff --check "\$\(git merge-base \S+ HEAD\)" HEAD/,
    'ci recipe does not check the commits from the merge base to HEAD');
  assert.match(body, /^git diff --check HEAD$/m,
    'ci recipe does not check uncommitted changes against HEAD');
  assert.doesNotMatch(body, /^git diff --check$/m, 'ci recipe still runs a bare git diff --check');
});

test('npm run test:offline and just ci share one wrapper that puts the stub ssh first', () => {
  const wrapper = path.join(root, 'scripts/test-offline.sh');
  const body = fs.readFileSync(wrapper, 'utf8');
  assert.match(body, /^PATH="\$root\/test\/support\/stub-bin:\$PATH"$/m, 'wrapper does not put the stub ssh first on PATH');
  assert.match(body, /^export PATH$/m, 'wrapper does not export PATH');
  assert.match(body, /--test --test-concurrency=1 test\/\*\.test\.js$/m, 'wrapper does not run every test file');
  const scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['test:offline'], 'sh scripts/test-offline.sh');
  // A fake node reports which ssh the suite would spawn by name.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fruitctl-wrapper-'));
  try {
    const fakeNode = path.join(dir, 'node');
    fs.writeFileSync(fakeNode, '#!/bin/sh\ncommand -v ssh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const result = spawnSync('/bin/sh', [wrapper, fakeNode], { encoding: 'utf8', timeout: 5000,
      cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.split('\n');
    assert.match(lines[0], /stub ssh/);
    assert.equal(lines[1], fs.realpathSync(stub));
    assert.deepEqual(lines.slice(2, 4), ['--test', '--test-concurrency=1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the stub ssh refuses without a network call', () => {
  const stat = fs.statSync(stub);
  assert.ok(stat.mode & 0o111, 'stub ssh is not executable');
  const result = spawnSync(stub, ['-T', 'target.example', 'true'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 255);
  assert.match(result.stderr, /stub ssh/);
});

test('AGENTS.md states the contributor rules and the ci gate', () => {
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const section = agents.split(/^## /m).find(part => part.startsWith('Contributing'));
  assert.ok(section, 'AGENTS.md has no Contributing section');
  for (const rule of ['TIN-', 'signed', 'merge commit', 'review', 'just ci', 'Swift']) {
    assert.ok(section.includes(rule), `Contributing section does not mention ${rule}`);
  }
});
