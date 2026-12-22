// The kind a session row is drawn as: `claude-chat` for a Claude session in the chat view (`ui: 'chat'`), else its agent (null for a plain terminal).
export const kindOfSession = row => (row && row.ui === 'chat' ? 'claude-chat' : (row && row.agent) || null);
