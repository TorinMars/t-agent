'use strict';
// The preload of the sign-in window (signin-window.js): what to show, and the answer. Names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

// The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
try { window.localStorage.setItem('ta-lang', ipcRenderer.sendSync('i18n:language') === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ }

contextBridge.exposeInMainWorld('tagentSignIn', Object.freeze({
  info: () => ipcRenderer.invoke('signin:info'),
  answer: value => ipcRenderer.invoke('signin:answer', value ? { username: String(value.username ?? ''), password: String(value.password ?? '') } : null),
}));
