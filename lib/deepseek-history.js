// Translate Claude Code's dynamic tool history for DeepSeek ("Agent backends" in docs/design/agent-backends.md).
// DeepSeek only accepts references to tools in the current request and does not support tool removals.
function adaptDeepSeekHistory(body) {
  if (!body || !Array.isArray(body.messages)) return body;
  const tools = (Array.isArray(body.tools) ? body.tools : []).filter(tool => tool && tool.name);
  const names = new Set(tools.map(tool => tool.name));
  const deferred = new Set(tools.filter(tool => tool.defer_loading === true).map(tool => tool.name));
  const describe = name => ({ type: 'text', text: `Previously available tool: ${name || 'unknown'}.` });
  const convert = (block, system = false) => {
    if (!block || typeof block !== 'object') return block;
    if (block.type === 'tool_addition') {
      const name = block.tool?.definition?.name || block.tool?.name || block.tool?.tool_name;
      return deferred.has(name)
        ? { type: 'tool_addition', tool: { type: 'tool_reference', name } }
        : system ? null : describe(name);
    }
    if (block.type === 'tool_removal') return system ? null : { type: 'text', text: `Tool removed: ${block.tool?.name || block.tool?.tool_name || 'unknown'}.` };
    if (block.type === 'tool_definition') return system ? null : describe(block.definition?.name);
    if (block.type === 'tool_reference' && !names.has(block.tool_name || block.name)) return describe(block.tool_name || block.name);
    if (Array.isArray(block.content)) return { ...block, content: block.content.map(item => convert(item)).filter(Boolean) };
    return block;
  };
  const messages = body.messages.map(message => Array.isArray(message.content)
    ? { ...message, content: message.content.map(item => convert(item, message.role === 'system')).filter(Boolean) }
    : message).filter(message => message.role !== 'system' || !Array.isArray(message.content) || message.content.length > 0);
  return { ...body, messages };
}

module.exports = { adaptDeepSeekHistory };
