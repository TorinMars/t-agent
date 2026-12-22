'use strict';
// The preload of the confirmation window (confirm-window.js): what to show, and the answer. Names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

// The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
const applyLanguage = lang => { try { window.localStorage.setItem('ta-lang', lang === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ } };
applyLanguage(ipcRenderer.sendSync('i18n:language'));

contextBridge.exposeInMainWorld('tagentConfirm', Object.freeze({
  info: () => ipcRenderer.invoke('confirm:info'),
  answer: yes => ipcRenderer.invoke('confirm:answer', yes === true),
}));
