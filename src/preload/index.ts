import { contextBridge, ipcRenderer } from 'electron'

const api = {
  connection: {
    save: (config: any) => ipcRenderer.invoke('connection:save', config),
    list: () => ipcRenderer.invoke('connection:list'),
    delete: (id: string) => ipcRenderer.invoke('connection:delete', id),
    test: (config: any) => ipcRenderer.invoke('connection:test', config),
    connect: (id: string) => ipcRenderer.invoke('connection:connect', id),
    disconnect: (id: string) => ipcRenderer.invoke('connection:disconnect', id)
  },
  mysql: {
    databases: (connectionId: string) => ipcRenderer.invoke('mysql:databases', connectionId),
    tables: (connectionId: string, database: string) => ipcRenderer.invoke('mysql:tables', connectionId, database),
    query: (connectionId: string, database: string, sql: string) => ipcRenderer.invoke('mysql:query', connectionId, database, sql),
    describe: (connectionId: string, database: string, table: string) => ipcRenderer.invoke('mysql:describe', connectionId, database, table)
  },
  history: {
    add: (connectionId: string, database: string, sql: string) => ipcRenderer.invoke('history:add', connectionId, database, sql),
    get: (connectionId?: string, limit?: number) => ipcRenderer.invoke('history:get', connectionId, limit),
    delete: (id: number) => ipcRenderer.invoke('history:delete', id),
    clear: (connectionId?: string) => ipcRenderer.invoke('history:clear', connectionId)
  },
  mcp: {
    start: (port?: number) => ipcRenderer.invoke('mcp:start', port),
    stop: () => ipcRenderer.invoke('mcp:stop'),
    status: () => ipcRenderer.invoke('mcp:status')
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:config:get'),
    setConfig: (config: { baseUrl?: string; model?: string; apiKey?: string; clearApiKey?: boolean }) =>
      ipcRenderer.invoke('ai:config:set', config),
    testConfig: (config: { baseUrl?: string; model?: string; apiKey?: string; clearApiKey?: boolean }) =>
      ipcRenderer.invoke('ai:config:test', config),
    ask: (request: { question: string; connectionId: string; database: string }) =>
      ipcRenderer.invoke('ai:ask', request),
    cancel: () => ipcRenderer.invoke('ai:cancel'),
    onProgress: (callback: (step: { label: string; detail: string }) => void) => {
      const listener = (_event: any, step: { label: string; detail: string }) => callback(step)
      ipcRenderer.on('ai:progress', listener)
      return () => ipcRenderer.removeListener('ai:progress', listener)
    }
  },
  settings: {
    clearAllHistory: () => ipcRenderer.invoke('settings:clear-all-history'),
    clearAllPools: () => ipcRenderer.invoke('settings:clear-all-pools')
  },
  onMenuNewConnection: (callback: () => void) => {
    ipcRenderer.on('menu:new-connection', callback)
    return () => ipcRenderer.removeListener('menu:new-connection', callback)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api