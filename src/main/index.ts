import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { join } from 'path'
import log from 'electron-log'
import { ConnectionManager } from './connection-manager'
import { McpServer } from './mcp-server'
import { readOmarchyTheme, startOmarchyThemeWatcher, OmarchyTheme } from './omarchy-theme'

log.initialize()
log.info('App starting...')

let mainWindow: BrowserWindow | null = null
let connectionManager: ConnectionManager | null = null
let mcpServer: McpServer | null = null
let stopThemeWatcher: (() => void) | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    autoHideMenuBar: true,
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

  ipcMain.handle('connection:save', async (_, config) => {
    await connectionManager?.ensureInitialized()
    return connectionManager?.saveConnection(config)
  })

  ipcMain.handle('connection:list', async () => {
    await connectionManager?.ensureInitialized()
    return connectionManager?.listConnections()
  })

  ipcMain.handle('connection:delete', async (_, id) => {
    await connectionManager?.ensureInitialized()
    return connectionManager?.deleteConnection(id)
  })

  ipcMain.handle('connection:test', async (_, config) => {
    return connectionManager?.testConnection(config)
  })

  ipcMain.handle('connection:connect', async (_, id) => {
    return connectionManager?.connect(id)
  })

  ipcMain.handle('connection:disconnect', async (_, id) => {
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

  ipcMain.handle('theme:get', async (): Promise<OmarchyTheme | null> => {
    return readOmarchyTheme()
  })
}

app.whenReady().then(() => {
  setupIpc()
  createWindow()

  stopThemeWatcher = startOmarchyThemeWatcher((theme) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('theme:changed', theme)
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  connectionManager?.closeAll()
  mcpServer?.stop()
  stopThemeWatcher?.()
  stopThemeWatcher = null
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