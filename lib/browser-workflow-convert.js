'use strict';
// Recording to workflow draft (package C). STUB until package C builds it: `lines` is an async iterable of the recording's JSON lines; the answer is
// { draft, warnings: [{ code, message, step? }], stats }. See "Making one from a recording" in docs/design/browser-workflows.md.
async function convertRecording(lines, { source = 'all', mainTab = null, name = '' } = {}) { // eslint-disable-line no-unused-vars
  return { draft: null, warnings: [], stats: {} };
}

module.exports = { convertRecording };
