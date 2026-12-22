'use strict';
// The preload of the confirmation window (confirm-window.js): what to show, and the answer. Names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tagentConfirm', Object.freeze({
  info: () => ipcRenderer.invoke('confirm:info'),
  answer: yes => ipcRenderer.invoke('confirm:answer', yes === true),
}));
