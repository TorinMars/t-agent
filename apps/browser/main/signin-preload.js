'use strict';
// The preload of the sign-in window (signin-window.js): what to show, and the answer. Names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tagentSignIn', Object.freeze({
  info: () => ipcRenderer.invoke('signin:info'),
  answer: value => ipcRenderer.invoke('signin:answer', value ? { username: String(value.username ?? ''), password: String(value.password ?? '') } : null),
}));
