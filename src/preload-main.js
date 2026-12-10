"use strict";

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('prosaBridge', {
    openBonus: () => ipcRenderer.send('bonus:open')
});
