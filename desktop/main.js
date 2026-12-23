/**
 * PanHub 桌面常驻壳（Electron Tray）
 *
 * 类似 Emby 的使用方式：不创建应用窗口，后端由内置官方 Node 二进制在后台运行，
 * 启动成功后自动用系统默认浏览器打开 PanHub；菜单栏 / 任务栏图标右键可访问或退出。
 *
 * - 业务由内置官方 Node 运行 backend/src/launcher.js，与 better-sqlite3 的 Node ABI 一致，
 *   同时复用 launcher.js 的环境代理重启逻辑（此时 process.execPath 就是内置 Node）
 * - 数据写入 userData/data，默认监听 0.0.0.0，局域网设备可直接访问本机 3000 端口
 * - 单实例锁防止重复启动后端；退出时清理后端子进程
 */
const { app, Menu, Tray, shell, dialog, nativeImage, clipboard } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

let backendProcess = null;
let tray = null;
let backendUrl = null;
let lanUrl = null;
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
const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(false));
    server.listen(port, '0.0.0.0', () => {
      server.close(() => resolve(true));
    });
  });
}

/** 优先固定 3000 端口（方便收藏书签），被占用则顺延到 3019，最后退回随机端口 */
async function pickPort() {
  for (let port = 3000; port <= 3019; port++) {
    if (await isPortFree(port)) return port;
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** 取本机局域网 IPv4，跳过回环与虚拟网卡，优先常见私有网段 */
function getLanAddress() {
  const virtualNic = /^(lo|utun|docker|vboxnet|vmnet|bridge|tailscale|wg|tun|ppp|awdl|llw)/i;
  const candidates = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (virtualNic.test(name)) continue;
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      candidates.push(item.address);
    }
  }
  const privateIp = candidates.find((ip) =>
    /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
  return privateIp || candidates[0] || null;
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
    if (isWindows) {
      spawn('taskkill', ['/pid', String(pid), '/f', '/t'], { windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    // 进程可能已退出
  }
}

function openPanHub() {
  if (backendUrl) shell.openExternal(backendUrl);
}

function buildMenu() {
  const loginSettings = app.getLoginItemSettings();
  return Menu.buildFromTemplate([
    {
      label: '访问 PanHub',
      click: openPanHub,
      enabled: Boolean(backendUrl),
    },
    ...(lanUrl ? [{
      label: '复制局域网地址',
      click: () => clipboard.writeText(lanUrl),
    }] : []),
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: loginSettings.openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({
          openAtLogin: item.checked,
          path: process.execPath,
          args: isPackaged || isWindows ? [] : [app.getAppPath()],
        });
      },
    },
    { type: 'separator' },
    {
      label: '退出 PanHub',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
}

function createTray() {
  const iconFile = isWindows ? 'tray-win.png' : 'tray.png';
  const assetsRoot = isPackaged
    ? path.join(process.resourcesPath, 'assets')
    : path.join(__dirname, 'assets');
  const icon = nativeImage.createFromPath(path.join(assetsRoot, iconFile));
  if (isMac) icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip(`PanHub - ${lanUrl || backendUrl}`);
  tray.setContextMenu(buildMenu());
  if (!isMac) tray.on('click', () => tray.popUpContextMenu());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(async () => {
    if (isMac) app.dock.hide();

    try {
      const port = await pickPort();
      backendUrl = `http://127.0.0.1:${port}`;
      const lanAddress = getLanAddress();
      if (lanAddress) lanUrl = `http://${lanAddress}:${port}`;
      backendProcess = spawn(nodeBin, [backendLauncher], {
        env: {
          ...process.env,
          NODE_ENV: 'production',
          // 未打包时用 Electron 二进制以纯 Node 模式运行后端；打包后是内置官方 node，无需此变量
          ...(isPackaged ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
          PANHUB_HOST: '0.0.0.0',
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
        if (isQuitting) return;
        dialog.showErrorBox('PanHub 后端已退出', `退出码 ${code ?? signal}\n\n${backendLog.slice(-2000)}`);
        app.quit();
      });

      await waitForHealth(port);
      createTray();
      shell.openExternal(backendUrl);
    } catch (err) {
      dialog.showErrorBox('PanHub 启动失败', `${err.message}\n\n${backendLog.slice(-2000)}`);
      stopBackend();
      app.quit();
    }
  });
}

app.on('before-quit', () => { isQuitting = true; stopBackend(); });
