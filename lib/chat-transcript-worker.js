'use strict';
// Everything that reads a whole transcript runs here, off the main thread: a transcript can be tens of megabytes and the same process serves every
// terminal. `runInWorker(job, file, options, timeoutMs)`: job 'history', 'picture', 'todos', 'search' or
// 'export'. One worker per file at a time (the next request
// waits its turn), and a request equal to one that is running shares its answer. The time limit counts from the start of the worker.
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const TIMEOUT_CODES = { history: 'CHAT_HISTORY_TIMEOUT', picture: 'CHAT_HISTORY_TIMEOUT', todos: 'CHAT_HISTORY_TIMEOUT', point: 'CHAT_HISTORY_TIMEOUT', leaf: 'CHAT_HISTORY_TIMEOUT', search: 'CHAT_SEARCH_TIMEOUT', export: 'CHAT_SEARCH_TIMEOUT' };

function work(job, file, options) {
  if (job === 'history') return require('./claude-transcript').historyPage(file, options);
  if (job === 'picture') return require('./claude-transcript').pictureOf(file, options);
  if (job === 'point') return require('./claude-transcript').rewindPoint(file, options);
  if (job === 'leaf') return require('./claude-transcript').chainLeaf(file, options);
  if (job === 'todos') {
    const todos = require('./chat-progress').createTodos();
    for (const message of require('./claude-transcript').readMessages(file, options)) todos.read(message);
    return todos.list();
  }
  const search = require('./chat-search');
  return job === 'search' ? search.search(file, options) : search.exportConversation(file, options);
}

if (!isMainThread && workerData && workerData.chatTranscript) {
  const { job, file, options } = workerData.chatTranscript;
  parentPort.postMessage(work(job, file, options));
}

function start(job, file, options, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { chatTranscript: { job, file, options } } });
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(TIMEOUT_CODES[job]), { statusCode: 504 }));
      worker.terminate();
    }, timeoutMs);
    worker.once('message', value => { clearTimeout(timer); resolve(value); });
    worker.once('error', error => { clearTimeout(timer); reject(error); });
    worker.once('exit', code => { clearTimeout(timer); if (code) reject(new Error('CHAT_FAILED')); });
  });
}

const running = new Map(); // request -> its promise
const lanes = new Map(); // file -> the end of its last request
function runInWorker(job, file, options, timeoutMs) {
  const key = JSON.stringify([job, file, options]);
  if (running.has(key)) return running.get(key);
  const answer = (lanes.get(file) || Promise.resolve()).then(() => start(job, file, options, timeoutMs));
  const done = answer.then(() => {}, () => {});
  running.set(key, answer);
  lanes.set(file, done);
  done.then(() => { running.delete(key); if (lanes.get(file) === done) lanes.delete(file); });
  return answer;
}

module.exports = { runInWorker };
