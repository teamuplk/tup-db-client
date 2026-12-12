import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { join } from 'path'
import log from 'electron-log'
import { ConnectionManager } from './connection-manager'
import { McpServer } from './mcp-server'
import { SchemaCache } from './schema-cache'
import { AiAgent, AiConfig, DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL, testAiConfig } from './ai-agent'

log.initialize()
log.info('App starting...')

let mainWindow: BrowserWindow | null = null
let connectionManager: ConnectionManager | null = null
let mcpServer: McpServer | null = null
let schemaCache: SchemaCache | null = null
let aiAgent: AiAgent | null = null

const API_KEY_SETTING = 'ai.apiKey'
const BASE_URL_SETTING = 'ai.baseUrl'
const MODEL_SETTING = 'ai.model'

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true
    },
    show: false
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  createMenu()
}

function createMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        { label: 'New Connection', click: () => mainWindow?.webContents.send('menu:new-connection') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' }
      ]
    }
  ]

  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
}

function setupIpc(): void {
  connectionManager = new ConnectionManager()
  mcpServer = new McpServer(connectionManager)
  schemaCache = new SchemaCache()
  aiAgent = new AiAgent(connectionManager, schemaCache)

  ipcMain.handle('connection:save', async (_, config) => {
    await connectionManager?.ensureInitialized()
    // Editing host/database invalidates anything cached for the old target.
    if (config?.id) schemaCache?.invalidate(config.id)
    return connectionManager?.saveConnection(config)
  })

  ipcMain.handle('connection:list', async () => {
    await connectionManager?.ensureInitialized()
    return connectionManager?.listConnections()
  })

  ipcMain.handle('connection:delete', async (_, id) => {
    await connectionManager?.ensureInitialized()
    schemaCache?.invalidate(id)
    return connectionManager?.deleteConnection(id)
  })

  ipcMain.handle('connection:test', async (_, config) => {
    return connectionManager?.testConnection(config)
  })

  ipcMain.handle('connection:connect', async (_, id) => {
    return connectionManager?.connect(id)
  })

  ipcMain.handle('connection:disconnect', async (_, id) => {
    schemaCache?.invalidate(id)
    return connectionManager?.disconnect(id)
  })

  ipcMain.handle('mysql:databases', async (_, connectionId) => {
    return connectionManager?.getDatabases(connectionId)
  })

  ipcMain.handle('mysql:tables', async (_, connectionId, database) => {
    return connectionManager?.getTables(connectionId, database)
  })

  ipcMain.handle('mysql:query', async (_, connectionId, database, sql) => {
    return connectionManager?.executeQuery(connectionId, database, sql)
  })

  ipcMain.handle('mysql:describe', async (_, connectionId, database, table) => {
    return connectionManager?.describeTable(connectionId, database, table)
  })

  ipcMain.handle('history:add', async (_, connectionId, database, sql) => {
    connectionManager?.addQueryHistory(connectionId, database, sql)
  })

  ipcMain.handle('history:get', async (_, connectionId, limit) => {
    return connectionManager?.getQueryHistory(connectionId, limit)
  })

  ipcMain.handle('history:delete', async (_, id) => {
    connectionManager?.deleteQueryHistoryItem(id)
  })

  ipcMain.handle('history:clear', async (_, connectionId) => {
    connectionManager?.clearQueryHistory(connectionId)
  })

  ipcMain.handle('settings:clear-all-history', async () => {
    connectionManager?.clearQueryHistory()
    return { success: true }
  })

  ipcMain.handle('settings:clear-all-pools', async () => {
    await connectionManager?.disconnectAll()
    schemaCache?.invalidate()
    return { success: true }
  })

  ipcMain.handle('mcp:start', async (_, port) => {
    return mcpServer?.start(port || 3456)
  })

  ipcMain.handle('mcp:stop', async () => {
    return mcpServer?.stop()
  })

  ipcMain.handle('mcp:status', async () => {
    return mcpServer?.getStatus()
  })

  // The API key is read and written only here. It is encrypted with
  // safeStorage before it reaches disk and is never returned to the renderer.
  ipcMain.handle('ai:config:get', async () => {
    await connectionManager?.ensureInitialized()
    const apiKey = (await connectionManager?.getSecretSetting(API_KEY_SETTING)) || ''
    return {
      baseUrl: (await connectionManager?.getSetting(BASE_URL_SETTING)) || DEFAULT_AI_BASE_URL,
      model: (await connectionManager?.getSetting(MODEL_SETTING)) || DEFAULT_AI_MODEL,
      hasApiKey: !!apiKey
    }
  })

  ipcMain.handle('ai:config:set', async (_, config) => {
    await connectionManager?.ensureInitialized()
    if (config?.baseUrl) await connectionManager?.setSetting(BASE_URL_SETTING, config.baseUrl)
    if (config?.model) await connectionManager?.setSetting(MODEL_SETTING, config.model)
    if (config?.clearApiKey) {
      await connectionManager?.setSecretSetting(API_KEY_SETTING, '')
    } else if (typeof config?.apiKey === 'string' && config.apiKey) {
      await connectionManager?.setSecretSetting(API_KEY_SETTING, config.apiKey)
    }
    const apiKey = (await connectionManager?.getSecretSetting(API_KEY_SETTING)) || ''
    return {
      baseUrl: (await connectionManager?.getSetting(BASE_URL_SETTING)) || DEFAULT_AI_BASE_URL,
      model: (await connectionManager?.getSetting(MODEL_SETTING)) || DEFAULT_AI_MODEL,
      hasApiKey: !!apiKey
    }
  })

  ipcMain.handle('ai:config:test', async (_, config) => {
    const apiKey = config?.clearApiKey
      ? ''
      : config?.apiKey || (await connectionManager?.getSecretSetting(API_KEY_SETTING)) || ''
    return testAiConfig({
      baseUrl: config?.baseUrl || (await connectionManager?.getSetting(BASE_URL_SETTING)) || DEFAULT_AI_BASE_URL,
      model: config?.model || (await connectionManager?.getSetting(MODEL_SETTING)) || DEFAULT_AI_MODEL,
      apiKey
    })
  })

  ipcMain.handle('ai:ask', async (_, request) => {
    const apiKey = (await connectionManager?.getSecretSetting(API_KEY_SETTING)) || ''
    const config: AiConfig = {
      baseUrl: (await connectionManager?.getSetting(BASE_URL_SETTING)) || DEFAULT_AI_BASE_URL,
      model: (await connectionManager?.getSetting(MODEL_SETTING)) || DEFAULT_AI_MODEL,
      apiKey
    }

    return aiAgent?.ask(request, config, step => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ai:progress', step)
      }
    })
  })

  ipcMain.handle('ai:cancel', async () => {
    aiAgent?.cancel()
    return { success: true }
  })
}

app.whenReady().then(() => {
  setupIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  connectionManager?.closeAll()
  mcpServer?.stop()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

process.on('uncaughtException', (error) => {
  log.error('Uncaught Exception:', error)
})

process.on('unhandledRejection', (reason) => {
  log.error('Unhandled Rejection:', reason)
})