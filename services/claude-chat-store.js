'use strict';
// What a Claude chat keeps in the database besides its row: the messages that wait to be read by Claude, so a restart does not lose them (their
// attachments as files under <data>/chat-queue), and the slash commands last seen in each working folder ("Restart and update" and "Commands" in
// docs/design/claude-chat.md). Tables claude_chat_queue and claude_chat_commands (db/index.js).
const fs = require('fs');
const path = require('path');

function createClaudeChatStore({ db, dir = () => path.join(require('../lib/data-home').paths().root, 'chat-queue'), now = Date.now } = {}) {
  const folder = (taskId, terminalId) => path.join(dir(), `${Number(taskId)}-${String(terminalId).replace(/[^\w-]/g, '')}`);
  const remove = target => { try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* the next sweep */ } };

  function saveQueue(taskId, terminalId, items) {
    const own = folder(taskId, terminalId);
    const rows = items.map((item, position) => {
      const attachments = [...item.images.map(image => ({ ...image, kind: 'image' })), ...(item.files || [])].map(({ data, ...meta }, index) => {
        const file = `${String(item.id).replace(/[^\w-]/g, '')}-${index}`;
        fs.mkdirSync(own, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(path.join(own, file))) fs.writeFileSync(path.join(own, file), Buffer.from(data, 'base64'), { mode: 0o600 });
        return { ...meta, file };
      });
      return [Number(taskId), String(terminalId), item.id, position, item.source, item.priority, item.text, JSON.stringify(attachments), item.at || now()];
    });
    db.transaction(() => {
      db.prepare('DELETE FROM claude_chat_queue WHERE task_id = ? AND terminal_id = ?').run(Number(taskId), String(terminalId));
      const add = db.prepare('INSERT INTO claude_chat_queue (task_id, terminal_id, id, position, source, priority, text, attachments, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const row of rows) add.run(...row);
    })();
    const kept = new Set(rows.flatMap(row => JSON.parse(row[7]).map(item => item.file)));
    if (!kept.size) return remove(own);
    for (const file of fs.readdirSync(own)) if (!kept.has(file)) remove(path.join(own, file));
  }

  function loadQueue(taskId, terminalId) {
    const own = folder(taskId, terminalId);
    const out = [];
    for (const row of db.prepare('SELECT * FROM claude_chat_queue WHERE task_id = ? AND terminal_id = ? ORDER BY position').all(Number(taskId), String(terminalId))) {
      const item = { id: row.id, source: row.source, priority: row.priority, text: row.text, at: row.at, images: [], files: [] };
      try {
        for (const { file, kind, ...meta } of JSON.parse(row.attachments)) {
          const data = fs.readFileSync(path.join(own, file)).toString('base64');
          if (kind === 'image') item.images.push({ media_type: meta.media_type, data });
          else item.files.push({ kind, ...meta, data });
        }
      } catch { continue; } // an attachment is gone: the message cannot be sent as it was
      out.push(item);
    }
    return out;
  }

  // The sessions with waiting messages: [{ task_id, terminal_id, at (the newest) }].
  const waiting = () => db.prepare('SELECT task_id, terminal_id, MAX(at) AS at FROM claude_chat_queue GROUP BY task_id, terminal_id').all();

  // Folders of sessions that have no waiting message any more (deleted rows and tasks).
  function sweep() {
    let names = [];
    try { names = fs.readdirSync(dir()); } catch { return; }
    const kept = new Set(waiting().map(row => path.basename(folder(row.task_id, row.terminal_id))));
    for (const name of names) if (!kept.has(name)) remove(path.join(dir(), name));
  }

  function saveCommands(workDir, commands) {
    if (!workDir || !commands.length) return;
    db.prepare('INSERT INTO claude_chat_commands (folder, commands, at) VALUES (?, ?, ?) ON CONFLICT(folder) DO UPDATE SET commands = excluded.commands, at = excluded.at')
      .run(workDir, JSON.stringify(commands), now());
    db.prepare('DELETE FROM claude_chat_commands WHERE folder NOT IN (SELECT folder FROM claude_chat_commands ORDER BY at DESC LIMIT 100)').run();
  }
  // -> { commands, known: 'folder' | 'other_folder' | 'none' }
  function commandsFor(workDir) {
    const read = row => { try { return JSON.parse(row.commands); } catch { return []; } };
    const own = workDir ? db.prepare('SELECT commands FROM claude_chat_commands WHERE folder = ?').get(workDir) : null;
    if (own) return { commands: read(own), known: 'folder' };
    const other = db.prepare('SELECT commands FROM claude_chat_commands ORDER BY at DESC LIMIT 1').get();
    // Another folder's project commands are not this one's.
    return other ? { commands: read(other).filter(item => item.source !== 'project'), known: 'other_folder' } : { commands: [], known: 'none' };
  }

  return { saveQueue, loadQueue, waiting, sweep, saveCommands, commandsFor };
}

module.exports = { createClaudeChatStore };
