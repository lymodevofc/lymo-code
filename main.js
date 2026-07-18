const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron')
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')

// ── Portable speed fix: keep the extract path fixed ────────────
// Redirect userData and temp to the folder next to the EXE so it
// doesn't re-extract on every launch
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
  app.setPath('userData', path.join(portableDir, 'LymoCode-data'))
  app.setPath('temp',     path.join(portableDir, 'LymoCode-temp'))
}

let mainWindow

Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]))

let forceQuit = false

function getPythonPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'python-embed', 'python.exe')
  }
  const local = path.join(__dirname, 'python-embed', 'python.exe')
  return fs.existsSync(local) ? local : 'python'
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200, height: 750, minWidth: 800, minHeight: 500,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
    title: 'Lymo Code',
    backgroundColor: '#1e1e1e',
    autoHideMenuBar: true
  })

  mainWindow.loadFile(path.join(__dirname, 'index.html'))

  mainWindow.on('close', (e) => {
    if (forceQuit) return
    e.preventDefault()
    mainWindow.webContents.send('app-close-requested')
  })

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const ctrl = input.control || input.meta
    if (!ctrl) return
    if (input.key === 'c') { mainWindow.webContents.copy(); event.preventDefault() }
    else if (input.key === 'v') { mainWindow.webContents.paste(); event.preventDefault() }
    else if (input.key === 'x') { mainWindow.webContents.cut(); event.preventDefault() }
    else if (input.key === 'a') { mainWindow.webContents.selectAll(); event.preventDefault() }
  })
}

ipcMain.handle('confirm-close', () => { forceQuit = true; mainWindow.close() })

app.whenReady().then(createWindow)
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

ipcMain.handle('new-file', async () => {
  const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
    title: 'Create New Python File',
    defaultPath: path.join(os.homedir(), 'Desktop', 'new_file.py'),
    filters: [{ name: 'Python Files', extensions: ['py'] }]
  })
  if (canceled || !filePath) return null
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, '# ' + path.basename(filePath) + '\n\n', 'utf-8')
  return filePath
})

ipcMain.handle('open-file', async () => {
  const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
    title: 'Open File', defaultPath: os.homedir(),
    filters: [{ name: 'Python Files', extensions: ['py'] }],
    properties: ['openFile']
  })
  if (canceled || !filePaths.length) return null
  return filePaths[0]
})

ipcMain.handle('read-file', (_, fullPath) => fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf-8') : '')
ipcMain.handle('write-file', (_, { fullPath, content }) => { fs.writeFileSync(fullPath, content, 'utf-8'); return true })

ipcMain.handle('ask-save', async (_, fileName) => {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: 'Unsaved Changes',
    message: `"${fileName}" has unsaved changes.`,
    detail: 'Do you want to save before closing?',
    buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2
  })
  return response
})

ipcMain.handle('save-as', async (_, { name, content }) => {
  const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
    title: 'Save As',
    defaultPath: path.join(os.homedir(), 'Desktop', name),
    filters: [{ name: 'Python Files', extensions: ['py'] }]
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})

let activeProc = null

ipcMain.handle('run-python', (_, { fullPath }) => {
  if (activeProc) { try { activeProc.kill() } catch(e) {} activeProc = null }
  const pythonExe = getPythonPath()
  const env = { ...process.env }
  if (app.isPackaged) {
    env.PYTHONHOME = path.join(process.resourcesPath, 'python-embed')
    env.PYTHONPATH = path.join(process.resourcesPath, 'python-embed', 'Lib')
  }
  const proc = spawn(pythonExe, ['-u', fullPath], { cwd: path.dirname(fullPath), env })
  activeProc = proc
  proc.stdout.on('data', d => mainWindow.webContents.send('py-stdout', d.toString()))
  proc.stderr.on('data', d => mainWindow.webContents.send('py-stderr', d.toString()))
  proc.on('close', code => { activeProc = null; mainWindow.webContents.send('py-close', code) })
  return true
})

ipcMain.handle('py-stdin', (_, text) => { if (activeProc && activeProc.stdin.writable) activeProc.stdin.write(text + '\n') })
ipcMain.handle('py-kill', () => { if (activeProc) { try { activeProc.kill() } catch(e) {} activeProc = null } })

// ── Quiz Persistent Storage ─────────────────────────────────────
const QUIZ_STORE = path.join(app.getPath('userData'), 'quizzes.json')

function loadQuizStore() {
  try { return JSON.parse(fs.readFileSync(QUIZ_STORE, 'utf-8')) } catch { return [] }
}
function saveQuizStore(data) {
  fs.writeFileSync(QUIZ_STORE, JSON.stringify(data, null, 2), 'utf-8')
}

// Return all quizzes
ipcMain.handle('quiz-list', () => loadQuizStore())

// Save quiz (new import)
ipcMain.handle('quiz-save', (_, quiz) => {
  const store = loadQuizStore()
  store.push(quiz)
  saveQuizStore(store)
  return quiz.id
})

// Update quiz (task code + taskIndex)
ipcMain.handle('quiz-update', (_, { id, taskIndex, tasks }) => {
  const store = loadQuizStore()
  const idx = store.findIndex(q => q.id === id)
  if (idx !== -1) {
    store[idx].taskIndex = taskIndex
    store[idx].tasks = tasks
    saveQuizStore(store)
  }
})

// Delete quiz
ipcMain.handle('quiz-delete', (_, id) => {
  const store = loadQuizStore()
  saveQuizStore(store.filter(q => q.id !== id))
})

// ── Settings Persistent Storage ─────────────────────────────────
const SETTINGS_STORE = path.join(app.getPath('userData'), 'settings.json')

function loadSettingsStore() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_STORE, 'utf-8')) } catch { return {} }
}

ipcMain.handle('settings-load', () => loadSettingsStore())
ipcMain.handle('settings-save', (_, data) => {
  const current = loadSettingsStore()
  fs.writeFileSync(SETTINGS_STORE, JSON.stringify({ ...current, ...data }, null, 2), 'utf-8')
  return true
})

ipcMain.handle('input-dialog', async (_, { title, message, placeholder }) => {
  // Electron has no native input dialog, so we use a custom modal from the renderer
  // This handler is just a placeholder — the renderer shows its own modal
  return null
})

ipcMain.handle('import-docx', async () => {
  const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Task File', defaultPath: os.homedir(),
    filters: [{ name: 'Word File', extensions: ['docx'] }],
    properties: ['openFile']
  })
  if (canceled || !filePaths.length) return null
  const mammoth = require('mammoth')
  const result = await mammoth.convertToHtml({ path: filePaths[0] }, {
    convertImage: mammoth.images.imgElement(image =>
      image.read('base64').then(data => ({ src: `data:${image.contentType};base64,${data}` })))
  })
  // Preserve multiple spaces — HTML normally collapses them
  const html = result.value.replace(/ {2,}/g, m => '&nbsp;'.repeat(m.length))
  return html
})

ipcMain.handle('select-task-folder', async () => {
  const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Folder to Save Task Files',
    defaultPath: os.homedir(), properties: ['openDirectory']
  })
  if (canceled || !filePaths.length) return null
  return filePaths[0]
})

ipcMain.handle('write-task-file', async (_, { folder, name, content, silent }) => {
  let filePath = path.join(folder, name)
  if (!silent && fs.existsSync(filePath)) {
    const { filePath: newPath, canceled } = await dialog.showSaveDialog(mainWindow, {
      title: `"${name}" already exists — save with a different name`, defaultPath: filePath,
      filters: [{ name: 'Python Files', extensions: ['py'] }]
    })
    if (canceled || !newPath) return null
    filePath = newPath
  }
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})
