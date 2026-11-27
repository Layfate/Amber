const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  filePath: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  clipboard: {
    write: (t) => ipcRenderer.invoke('clipboard:write', t),
    writeImage: (rel) => ipcRenderer.invoke('clipboard:writeImage', rel),
    payload: (opts) => ipcRenderer.invoke('clipboard:payload', opts),
  },
  notes: {
    list: () => ipcRenderer.invoke('notes:list'),
    read: (name) => ipcRenderer.invoke('notes:read', name),
    write: (name, content) => ipcRenderer.invoke('notes:write', name, content),
    create: (base) => ipcRenderer.invoke('notes:create', base),
    rename: (a, b) => ipcRenderer.invoke('notes:rename', a, b),
    remove: (name) => ipcRenderer.invoke('notes:delete', name),
    path: (name) => ipcRenderer.invoke('notes:path', name),
    saveImage: (noteName, bytes, ext) => ipcRenderer.invoke('notes:saveImage', noteName, bytes, ext),
    assetPath: (rel) => ipcRenderer.invoke('notes:assetPath', rel),
    showAsset: (rel) => ipcRenderer.invoke('notes:showAsset', rel),
    openAsset: (rel) => ipcRenderer.invoke('notes:openAsset', rel),
    openFolder: () => ipcRenderer.invoke('notes:openFolder'),
    onChanged: (cb) => ipcRenderer.on('notes:changed', () => cb()),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    pickFolder: (current) => ipcRenderer.invoke('dialog:pickFolder', current),
  },
  term: {
    create: (opts) => ipcRenderer.invoke('term:create', opts),
    write: (id, data) => ipcRenderer.send('term:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
    kill: (id) => ipcRenderer.send('term:kill', id),
    onData: (cb) => ipcRenderer.on('term:data', (_e, id, data) => cb(id, data)),
    onExit: (cb) => ipcRenderer.on('term:exit', (_e, id, code) => cb(id, code)),
  },
  openExternal: (url) => ipcRenderer.send('open:external', url),
});
