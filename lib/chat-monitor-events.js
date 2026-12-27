'use strict';
// When a monitor's last event came ("Background tasks" in docs/design/claude-chat.md). The SDK's stream carries no message for a monitor's output line;
// the transcript does, as the queued notification `<task-notification>` with a `<task-id>` and an `<event>` and no `<status>`, with its time. Only what
// was appended since the last read is read. A monitor of a sub-agent writes into the sub-agent's transcript and gets no time.
const fs = require('fs');

const MAX_BYTES = 256 * 1024;

// -> { offset, events: Map<task id, time in ms of its newest event> }. `from`: the offset of the last read (0 at first: the last MAX_BYTES).
function readMonitorEvents(file, from = 0) {
  const events = new Map();
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile()) return { offset: from, events };
    const start = Math.max(stat.size < from ? 0 : from, stat.size - MAX_BYTES);
    const buffer = Buffer.alloc(stat.size - start);
    const length = fs.readSync(descriptor, buffer, 0, buffer.length, start);
    const end = buffer.lastIndexOf(10, length - 1) + 1; // a line that is still being written waits
    for (const line of buffer.toString('utf8', 0, end).split('\n')) {
      if (!line.includes('<event>')) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const queued = row.type === 'queue-operation' && row.operation === 'enqueue';
      if (!queued && !(row.type === 'user' && row.origin && row.origin.kind === 'task-notification')) continue;
      const text = queued ? row.content : row.message && row.message.content;
      if (typeof text !== 'string' || !text.startsWith('<task-notification>') || text.includes('<status>')) continue;
      const id = /<task-id>([^<]+)<\/task-id>/.exec(text);
      const at = Date.parse(row.timestamp);
      if (id && at > (events.get(id[1]) || 0)) events.set(id[1], at);
    }
    return { offset: start + end, events };
  } catch {
    return { offset: from, events };
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

module.exports = { readMonitorEvents };
