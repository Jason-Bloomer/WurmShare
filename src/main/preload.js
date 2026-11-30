'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wurm', {
    init: () => ipcRenderer.invoke('init'),
    ui: (ev) => ipcRenderer.send('ui', ev),
    on: (channel, cb) => {
        if (!['ctl', 'cs', 'party'].includes(channel)) return;
        ipcRenderer.on(channel, (_e, payload) => cb(payload));
    },
});
