// SPDX-License-Identifier: MIT
// One error-code register for the daemon, FruitctlHost, broker, relay, MCP
// server and tool layer: every code raised in source is listed in
// docs/architecture.md, and every listed code is raised somewhere or reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TYPED_REFUSAL_CODES, DESKTOP_REFUSAL_CODES, BRIDGE_ERROR_CODES } from '../lib/mcp/capabilities.js';

const root = path.resolve(import.meta.dirname, '..');
const sources = (dir, pattern) => fs.readdirSync(path.join(root, dir), { recursive: true })
  .filter(name => pattern.test(name)).map(name => path.join(dir, name));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Every JavaScript file whose errors can reach an agent. lib/install is the
// operator's installer and doctor: its codes are doctor findings, listed in
// docs/permissions.md and docs/target-profile.md, not MCP error codes.
const DOCTOR_ONLY = path.join('lib', 'install') + path.sep;
const JS_SOURCES = [...sources('lib', /\.m?js$/).filter(file => !file.startsWith(DOCTOR_ONLY)),
  ...sources('tools', /\.m?js$/), ...sources('bin', /\.m?js$/), 'index.js'];
const SWIFT_SOURCES = [...sources('ClaudeKVM-Daemon', /\.swift$/), ...sources('FruitctlHost', /\.swift$/)];

// Registered codes that no source in this repository emits. Each names why
// the row stays.
const RESERVED = new Map([
  ['-32602', 'accepted from a native reply as a first cause; no daemon or Host source emits it'],
  ['-32603', 'accepted from a native reply as a first cause; no daemon or Host source emits it'],
]);

const NAME = '[a-z][a-z0-9_]*';
const VALUE = `'(${NAME})'|(-32\\d{3})\\b|([A-Z][A-Z0-9_]*)\\b`;
// Helpers that take a message first and a code second.
const HELPERS = 'preAdmissionRefusal|refusal|refuse|typedError';

/** String and numeric constants (`const NAME = 'code'` or `= -32nnn`). */
function constants(texts) {
  const values = new Map();
  for (const text of texts) {
    for (const [, name, value] of text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*('[a-z][a-z0-9_]*'|-32\d{3})\s*;/g)) {
      values.set(name, value.replace(/'/g, ''));
    }
  }
  return values;
}

/** Error classes whose constructor stores its first argument as `code`. */
function typedErrorClasses(texts) {
  const classes = new Set();
  for (const text of texts) {
    for (const [, name, param, body] of text.matchAll(
      /\bclass\s+(\w+)\s+extends\s+Error\s*\{\s*constructor\(\s*(\w+)[^)]*\)\s*\{([^}]*)\}/g)) {
      if (new RegExp(`\\bthis\\.code\\s*=\\s*${param}\\b`).test(body)) classes.add(name);
    }
  }
  return classes;
}

/** Codes the JavaScript sources set on an error or a response, by file. */
function producedInJavaScript() {
  const texts = new Map(JS_SOURCES.map(file => [file, read(file)]));
  const named = constants(texts.values());
  const classes = [...typedErrorClasses(texts.values())];
  const patterns = [
    new RegExp(`\\bcode\\s*[:=]\\s*(?:[^,;}\\n]*\\|\\|\\s*)?(?:${VALUE})`, 'g'),
    new RegExp(`_CODE\\s*=\\s*(?:${VALUE})`, 'g'),
    new RegExp(`\\b(?:${HELPERS})\\((?:[^()]|\\([^()]*\\))*?,\\s*(?:${VALUE})\\s*(?:,[^)]*)?\\)`, 'g'),
    ...classes.map(name => new RegExp(`\\bnew\\s+${name}\\(\\s*(?:${VALUE})`, 'g')),
  ];
  const codes = new Map();
  for (const [file, text] of texts) {
    for (const pattern of patterns) {
      for (const [, literal, numeric, constant] of text.matchAll(pattern)) {
        const code = literal ?? numeric ?? named.get(constant);
        if (code !== undefined) codes.set(code, codes.get(code) ?? file);
      }
    }
  }
  return { codes, classes };
}

/** Numeric codes and Host refusal raw values the Swift sources emit. */
function producedInSwift() {
  const codes = new Map();
  for (const file of SWIFT_SOURCES) {
    const text = read(file);
    for (const [code] of text.matchAll(/-32\d{3}\b/g)) codes.set(code, codes.get(code) ?? file);
    for (const [, code] of text.matchAll(/\bcase\s+\w+\s*=\s*"([a-z][a-z0-9_]*)"/g)) codes.set(code, codes.get(code) ?? file);
  }
  return codes;
}

/** The register: every code in the first column of docs/architecture.md's Error codes table. */
function registeredCodes() {
  const doc = read('docs/architecture.md');
  const section = doc.split('\n## Error codes\n')[1]?.split('\n## ')[0];
  assert.ok(section, 'docs/architecture.md has an Error codes section');
  const registered = new Set();
  for (const row of section.split('\n').filter(line => line.startsWith('| `'))) {
    for (const [, code] of row.split('|')[1].matchAll(/`([^`]+)`/g)) {
      assert.ok(!registered.has(code), `${code} is registered once`);
      registered.add(code);
    }
  }
  return registered;
}

test('every error code raised in source is in the architecture register', () => {
  const registered = registeredCodes();
  const { codes: produced } = producedInJavaScript();
  const raised = new Map(produced);
  const add = (code, file) => raised.set(code, raised.get(code) ?? file);
  // Numeric JSON-RPC codes anywhere in the native or JavaScript sources.
  for (const file of [...JS_SOURCES, ...SWIFT_SOURCES]) {
    for (const [code] of read(file).matchAll(/-32\d{3}\b/g)) add(code, file);
  }
  for (const code of [...TYPED_REFUSAL_CODES, ...DESKTOP_REFUSAL_CODES, ...BRIDGE_ERROR_CODES]) add(code, 'capabilities.js');
  assert.ok(raised.size > 30, 'the scan found the known codes');
  const missing = [...raised].filter(([code]) => !registered.has(code)).map(([code, file]) => `${code} (${file})`);
  assert.deepEqual(missing, []);
});

test('the scan reads the tool layer and its typed error constructor', () => {
  const { codes, classes } = producedInJavaScript();
  assert.ok(JS_SOURCES.includes(path.join('tools', 'computer-alias.js')));
  assert.ok(JS_SOURCES.includes(path.join('bin', 'fruitctl.mjs')));
  assert.ok(classes.includes('ComputerAliasError'), 'ComputerAliasError stores its first argument as code');
  assert.ok(!classes.includes('SecretError'), 'SecretError takes a reason; its code is fixed');
  for (const code of ['invalid_arguments', 'unsupported_key', 'unsupported_action']) {
    assert.ok(codes.has(code), `${code} is found in the tool layer`);
  }
  // A SecretError reason is data.reason, never a code.
  assert.ok(!codes.has('mode_too_open'));
  // Constants resolve: wake.mjs sets code: DISPLAY_ASLEEP.
  assert.ok(codes.has('display_asleep'));
});

test('every registered code is raised somewhere or reserved with a reason', () => {
  const registered = registeredCodes();
  const produced = new Map([...producedInJavaScript().codes, ...producedInSwift()]);
  const dead = [...registered].filter(code => !produced.has(code) && !RESERVED.has(code));
  assert.deepEqual(dead, []);
  for (const [code] of RESERVED) {
    assert.ok(registered.has(code), `reserved ${code} is registered`);
    assert.ok(!produced.has(code), `reserved ${code} is not raised; move it out of RESERVED`);
  }
});
