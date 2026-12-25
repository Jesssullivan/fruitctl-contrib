// SPDX-License-Identifier: MIT
// Unknown fields and action names (TIN-5385). A mouse_click sent with
// `clicks: 2` was accepted, posted one click and let the text after it run as
// key commands. Offline; the executor only records what would be sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/mcp/server.js';

async function connect(t) {
  const batches = [];
  const { server } = createMcpServer({ executor: { async execute(actions) {
    batches.push(actions);
    return actions.map(() => ({ result: { detail: 'OK' } }));
  } } });
  const client = new Client({ name: 'offline-unknown-field-fixture', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { batches, client, call: (name, args) => client.callTool({ name, arguments: args }) };
}

const area = { x: 1, y: 2, width: 30, height: 40 };

test('a single call with an unknown field or action is refused by name and sends nothing', async (t) => {
  const { batches, call } = await connect(t);
  for (const [args, named] of [
    [{ action: 'mouse_click', x: 1, y: 2, clicks: 2 }, /Unknown field "clicks"/],
    [{ action: 'mouse_click', x: 1, y: 2, clicks: 2, hold: true }, /Unknown field "clicks", "hold"/],
    [{ action: 'diff_check', regions: [{ ...area, w: 3 }] }, /Unknown field "w" at regions\[0\]/],
    [{ action: 'key_press', key: 'x' }, /Unknown action "key_press"/],
  ]) {
    const result = await call('vnc_command', args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, named);
    assert.match(result.content[0].text, /Nothing was sent\./);
  }
  assert.deepEqual(batches, []);
});

test('an unknown field or action in any step refuses the whole queue before its first step', async (t) => {
  const { batches, call } = await connect(t);
  const first = [{ action: 'mouse_click', x: 1, y: 2 }, { action: 'key_type', text: 'a' }];
  for (const [step, named] of [
    [{ action: 'mouse_click', x: 1, y: 2, clicks: 2 }, /Unknown field "clicks" at actions\[2\]/],
    [{ action: 'mouse_click', x: 1, y: 2, expect: { stable: 500 } }, /Unknown field "stable" at actions\[2\]\.expect/],
    [{ action: 'mouse_click', x: 1, y: 2, expect: { change_in: { ...area, w: 3 } } },
      /Unknown field "w" at actions\[2\]\.expect\.change_in/],
    // A vnc_command action that a queue does not take is named too.
    [{ action: 'zoom' }, /Unknown action "zoom".* at actions\[2\]\.action/],
  ]) {
    const result = await call('action_queue', { actions: [...first, step] });
    assert.equal(result.isError, true, JSON.stringify(step));
    assert.match(result.content[0].text, named);
    assert.match(result.content[0].text, /Nothing was sent\./);
  }
  const beside = await call('action_queue', { actions: first, expect: { stable_ms: 500 } });
  assert.equal(beside.isError, true);
  assert.match(beside.content[0].text, /Unknown field "expect"/);
  assert.deepEqual(batches, []);
  assert.equal((await call('action_queue', { actions: first })).isError, undefined);
  assert.deepEqual(batches, [first]);
});

test('the computer alias refuses an unknown field in either shape and sends nothing', async (t) => {
  const { batches, client, call } = await connect(t);
  const click = { type: 'click', x: 1, y: 2, button: 'left' };
  for (const [args, named, code] of [
    // Anthropic shape. `key` is the modifier field of Anthropic's reference tool.
    [{ action: 'left_click', coordinate: [1, 2], clicks: 2 }, /Unknown field "clicks"/],
    [{ action: 'left_click', coordinate: [1, 2], key: 'shift' }, /Unknown field "key"/],
    [{ action: click, clicks: 2 }, /Unknown field "clicks"/],
    // OpenAI shape. A field of another action is unknown to this one.
    [{ action: { ...click, clicks: 2 } }, /Unknown field "clicks" at action/, 'invalid_arguments'],
    [{ action: { ...click, clicks: 2, keys: null } }, /Unknown field "clicks" at action/, 'invalid_arguments'],
    [{ action: { type: 'double_click', x: 1, y: 2, text: 'a' } }, /Unknown field "text" at action/, 'invalid_arguments'],
    [{ action: { type: 'type', text: 'a', enter: true } }, /Unknown field "enter" at action/, 'invalid_arguments'],
    [{ action: { type: 'wait', keys: ['SHIFT'] } }, /Unknown field "keys" at action/, 'invalid_arguments'],
    [{ action: { type: 'drag', path: [{ x: 1, y: 2 }, { x: 3, y: 4, hold: 1 }] } },
      /Unknown field "hold" at action\.path\[1\]/, 'invalid_arguments'],
    // OpenAI publishes `keys` here, but the alias cannot hold them.
    ...[click, { type: 'double_click', x: 1, y: 2 }, { type: 'move', x: 1, y: 2 },
      { type: 'drag', path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, { type: 'scroll', x: 1, y: 2, scroll_x: 0, scroll_y: 100 },
    ].map(action => [{ action: { ...action, keys: ['SHIFT'] } }, new RegExp(`${action.type} with keys`), 'unsupported_action']),
  ]) {
    const result = await call('computer', args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, named);
    assert.match(result.content[0].text, /Nothing was sent\./);
    assert.equal(result.structuredContent?.code, code, JSON.stringify(args));
  }
  assert.deepEqual(batches, []);
  const { tools } = await client.listTools();
  assert.equal(tools.find(tool => tool.name === 'computer').inputSchema.additionalProperties, false);
});

test('every OpenAI field is still accepted, and a null or empty keys asks for nothing', async (t) => {
  const { batches, call } = await connect(t);
  const at = { x: 1, y: 2 };
  for (const [action, sent] of [
    [{ type: 'click', ...at, button: 'right' }, { action: 'mouse_click', ...at, button: 'right' }],
    [{ type: 'double_click', ...at }, { action: 'mouse_double_click', ...at }],
    [{ type: 'move', ...at }, { action: 'mouse_move', ...at }],
    [{ type: 'drag', path: [at, { x: 3, y: 4 }] }, { action: 'mouse_drag', ...at, toX: 3, toY: 4 }],
    [{ type: 'scroll', ...at, scroll_x: 0, scroll_y: 100 }, { action: 'scroll', ...at, direction: 'down', amount: 1 }],
    [{ type: 'type', text: 'a' }, { action: 'key_type', text: 'a' }],
    [{ type: 'screenshot' }, { action: 'screenshot' }],
    [{ type: 'wait' }, { action: 'wait' }],
  ]) {
    for (const keys of [{}, { keys: null }, { keys: [] }]) {
      const result = await call('computer', { action: { ...action, ...keys } });
      assert.equal(result.isError, undefined, `${JSON.stringify({ ...action, ...keys })}: ${result.content[0].text}`);
      assert.deepEqual(batches.pop(), [sent]);
    }
  }
  assert.equal((await call('computer', { action: { type: 'keypress', keys: ['CTRL', 'A'] } })).isError, undefined);
  assert.deepEqual(batches, [[{ action: 'key_combo', keys: ['ctrl', 'a'] }]]);
});

test('a field named __proto__ is refused by name in every input tool and sends nothing', async (t) => {
  const { batches, call } = await connect(t);
  // JSON.parse makes it an ordinary field, as the stdio transport does. zod
  // skipped it, or took its value as the prototype of an OpenAI action.
  for (const [name, args, at] of [
    ['vnc_command', '{"action":"mouse_click","x":1,"y":2,"__proto__":{"modifiers":["cmd"]}}', ''],
    ['vnc_command', '{"action":"mouse_click","x":1,"y":2,"__proto__":1}', ''],
    ['computer', '{"action":"left_click","coordinate":[1,2],"__proto__":{"text":"cmd"}}', ''],
    ['computer', '{"action":{"type":"click","x":1,"y":2},"__proto__":null}', ''],
    ['computer', '{"action":{"type":"click","x":1,"y":2,"__proto__":{"button":"right"}}}', ' at action'],
    ['computer', '{"action":{"type":"click","x":1,"y":2,"__proto__":1}}', ' at action'],
    ['action_queue', '{"actions":[{"action":"mouse_click","x":1,"y":2}],"__proto__":{"a":1}}', ''],
    ['action_queue', '{"actions":[{"action":"mouse_click","x":1,"y":2,"__proto__":{"a":1}}]}', ' at actions[0]'],
  ]) {
    const result = await call(name, JSON.parse(args));
    assert.equal(result.isError, true, args);
    assert.ok(result.content[0].text.endsWith(`Nothing was sent. Unknown field "__proto__"${at}`), result.content[0].text);
  }
  assert.deepEqual(batches, []);
});

// One call per documented action shape. Together they use every published
// field, so a field that the schema gains or loses fails the test below.
const pointer = { x: 1, y: 2, app: 'com.example.App', window: 'Title' };
const shared = [
  { action: 'diff_check', regions: [area], ignore: [area] },
  { action: 'wait_for_stable', stable_ms: 100, timeout_ms: 500, regions: [area], ignore: [area] },
  { action: 'mouse_click', ...pointer, button: 'right', modifiers: ['cmd'] },
  { action: 'mouse_drag', ...pointer, toX: 3, toY: 4, button: 'left' },
  { action: 'nudge', dx: 1, dy: -1 },
  { action: 'scroll', ...pointer, direction: 'down', amount: 2 },
  { action: 'key_tap', key: 'escape', app: 'com.example.App', window: 'Title' },
  { action: 'key_combo', keys: ['cmd', 'a'] },
  { action: 'hold_key', key: 'shift', duration_ms: 20 },
  { action: 'key_type', text: 'a' },
  { action: 'type_secret', ref: 'canary', x: 1, y: 2 },
  { action: 'wait', ms: 50 },
];
const single = [
  ...shared,
  { action: 'screenshot', format: 'png' },
  { action: 'zoom', ...area, max_dimension: 640 },
  { action: 'mouse_drag', ...pointer, fine_dx: 1, fine_dy: -1, modifiers: ['shift'] },
  { action: 'ax_snapshot', depth: 3, focused_app: true, menu_extras: false },
  { action: 'ax_snapshot', root: 'menu', max_nodes: 50 },
  { action: 'click_element', ref: 'ax:1:0.2' },
  { action: 'set_element_value', ref: 'ax:1:0.2', value: 18, app: 'com.example.App' },
  { action: 'step_element', ref: 'ax:1:0.2', steps: -2, app: 'com.example.App' },
  { action: 'configure', reset: true },
  { action: 'configure', max_dimension: 1280, cursor_crop_radius: 100, click_hold_ms: 1, double_click_gap_ms: 1,
    hover_settle_ms: 1, drag_position_ms: 1, drag_press_ms: 1, drag_step_ms: 1, drag_settle_ms: 1,
    drag_pixels_per_step: 1, drag_min_steps: 1, scroll_press_ms: 1, scroll_tick_ms: 1, key_hold_ms: 1,
    combo_mod_ms: 1, type_key_ms: 1, type_inter_key_ms: 1, type_shift_ms: 1, paste_settle_ms: 1,
    paste_restore_ms: 1 },
];
const fieldsOf = calls => [...new Set(calls.flatMap(Object.keys))].sort();

test('every published field is still accepted and reaches the executor', async (t) => {
  const { batches, client, call } = await connect(t);
  const { tools } = await client.listTools();
  const schema = name => tools.find(tool => tool.name === name).inputSchema;
  const command = schema('vnc_command');
  const step = schema('action_queue').properties.actions.items;
  assert.deepEqual(fieldsOf(single), Object.keys(command.properties).sort());
  assert.deepEqual([...fieldsOf(shared), 'expect'].sort(), Object.keys(step.properties).sort());
  // The published schemas say so too, for a client that checks first.
  for (const object of [command, schema('action_queue'), step, step.properties.expect]) {
    assert.equal(object.additionalProperties, false);
  }
  for (const input of single) {
    const result = await call('vnc_command', input);
    assert.equal(result.isError, undefined, `${JSON.stringify(input)}: ${result.content[0].text}`);
    assert.deepEqual(batches.pop(), [input]);
  }
  assert.equal((await call('action_queue', { actions: shared })).isError, undefined);
  assert.deepEqual(batches.pop(), shared);
  // expect is expanded around its step; a reserved kind keeps its own refusal.
  const expect = { change_in: area, stable_ms: 100, timeout_ms: 500 };
  assert.equal((await call('action_queue', { actions: [{ ...shared[2], expect }] })).isError, undefined);
  assert.deepEqual(batches.pop().map(({ action }) => action),
    ['expect_baseline', 'mouse_click', 'expect_change', 'wait_for_stable']);
  for (const kind of ['ax_exists', 'ocr_contains']) {
    const reserved = await call('action_queue', { actions: [{ ...shared[2], expect: { [kind]: 'x' } }] });
    assert.equal(reserved.structuredContent.error.code, 'unsupported_expectation');
  }
  assert.deepEqual(batches, []);
});
