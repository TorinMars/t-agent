'use strict';
// Runs lib/chat-search.js off the main thread. `runInWorker(job, { file, ... }, timeoutMs)`: job 'search' or 'export'.
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

if (!isMainThread && workerData && workerData.chatTranscript) {
  const search = require('./chat-search');
  const { job, file, options } = workerData.chatTranscript;
  parentPort.postMessage(job === 'search' ? search.search(file, options) : search.exportConversation(file, options));
}

function runInWorker(job, file, options, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { chatTranscript: { job, file, options } } });
    const timer = setTimeout(() => {
      reject(Object.assign(new Error('CHAT_SEARCH_TIMEOUT'), { statusCode: 504 }));
      worker.terminate();
    }, timeoutMs);
    worker.once('message', value => { clearTimeout(timer); resolve(value); });
    worker.once('error', error => { clearTimeout(timer); reject(error); });
    worker.once('exit', code => { clearTimeout(timer); if (code) reject(new Error('CHAT_FAILED')); });
  });
}

module.exports = { runInWorker };
