const test = require('node:test');
const assert = require('node:assert/strict');
const { adaptDeepSeekHistory } = require('../lib/deepseek-history');

test('converts historical definitions and removals without inventing available tools', () => {
  const body = {
    tools: [{ name: 'current', defer_loading: true, input_schema: { type: 'object' } }],
    messages: [
      { role: 'system', content: [
        { type: 'tool_addition', tool: { type: 'tool_definition', definition: { name: 'current' } } },
        { type: 'tool_addition', tool: { type: 'tool_definition', definition: { name: 'retired' } } },
        { type: 'tool_removal', tool: { type: 'tool_reference', name: 'retired' } },
      ] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: [
        { type: 'tool_reference', tool_name: 'current' },
        { type: 'tool_reference', tool_name: 'retired' },
      ] }] },
    ],
  };
  const result = adaptDeepSeekHistory(body);
  assert.deepEqual(result.messages[0].content[0], { type: 'tool_addition', tool: { type: 'tool_reference', name: 'current' } });
  assert.equal(result.messages[0].content.length, 1);
  assert.equal(result.messages[1].content[0].content[0].type, 'tool_reference');
  assert.equal(result.messages[1].content[0].content[1].type, 'text');
  assert.equal(result.messages[1].content[0].tool_use_id, 'call');
  assert.equal(body.messages[0].content[0].tool.type, 'tool_definition');
});

test('drops an empty tool-only system update without changing the preceding prompt', () => {
  const body = { tools: [], messages: [
    { role: 'user', content: 'Hello' },
    { role: 'system', content: [{ type: 'tool_removal', tool: { type: 'tool_reference', name: 'old' } }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
  ] };
  const result = adaptDeepSeekHistory(body);
  assert.deepEqual(result.messages, [body.messages[0], body.messages[2]]);
  assert.equal(body.messages.length, 3);
});
