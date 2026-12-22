/**
 * PanHub 桌面壳（Electron）
 *
 * 只负责窗口与生命周期，业务由内置官方 Node 二进制启动 backend/src/launcher.js：
 * - 与 backend/node_modules 中的 better-sqlite3 使用同一套 Node ABI，避免 Electron ABI 重建
 * - 直接复用 launcher.js 的环境代理重启逻辑（此时 process.execPath 就是内置 Node，而非 Electron）
 * - 数据写入 userData/data，端口随机，仅监听 127.0.0.1，避免与 Docker / 本地服务冲突
 */
const { app, BrowserWindow, shell, dialog } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

let backendProcess = null;
let mainWindow = null;
let backendLog = '';
let isQuitting = false;
let backendExited = false;

const isPackaged = app.isPackaged;
const resourceRoot = isPackaged
  ? path.join(process.resourcesPath, 'app')
  : path.resolve(__dirname, '..');
const nodeBin = isPackaged
  ? path.join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
  : process.execPath;
const backendLauncher = path.join(resourceRoot, 'backend', 'src', 'launcher.js');
const dataDir = path.join(app.getPath('userData'), 'data');

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitForHealth(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1500 }, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 400) resolve();
        else retry();
      });
      req.on('error', retry);
      req.on('timeout', () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (backendExited) reject(new Error('后端进程提前退出'));
      else if (Date.now() >= deadline) reject(new Error('后端启动超时（30 秒）'));
      else setTimeout(attempt, 300);
    };
    attempt();
  });
}

function stopBackend() {
  if (!backendProcess || backendProcess.killed) return;
  const pid = backendProcess.pid;
  backendProcess = null;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/f', '/t'], { windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    // 进程可能已退出
  }
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'PanHub',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (target !== url && /^https?:\/\//.test(target)) {
      event.preventDefault();
      shell.openExternal(target);
    }
  });
  mainWindow.loadURL(url).catch((err) => {
    dialog.showErrorBox('PanHub 页面加载失败', String(err));
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(async () => {
  try {
    const port = await pickFreePort();
    backendProcess = spawn(nodeBin, [backendLauncher], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PANHUB_HOST: '127.0.0.1',
        PANHUB_PORT: String(port),
        PANHUB_DATA_DIR: dataDir,
        PANHUB_LOG_DIR: path.join(dataDir, 'logs'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    backendProcess.stdout.on('data', (chunk) => { backendLog += chunk.toString(); });
    backendProcess.stderr.on('data', (chunk) => { backendLog += chunk.toString(); });
    backendProcess.on('exit', (code, signal) => {
      backendExited = true;
      if (app.isReady() && !isQuitting) {
        dialog.showErrorBox('PanHub 后端已退出', `退出码 ${code ?? signal}\n\n${backendLog.slice(-2000)}`);
      }
    });

    await waitForHealth(port);
    createWindow(`http://127.0.0.1:${port}`);
  } catch (err) {
    dialog.showErrorBox('PanHub 启动失败', `${err.message}\n\n${backendLog.slice(-2000)}`);
    stopBackend();
    app.quit();
  }
});

app.on('before-quit', () => { isQuitting = true; stopBackend(); });
app.on('window-all-closed', () => app.quit());
