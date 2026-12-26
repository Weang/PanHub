import { defineStore } from 'pinia';

const listeners = new Set();

/**
 * 订阅后端 SSE 事件。返回取消订阅函数。
 * @param {(type: string, data: any) => void} handler
 */
export function onServerEvent(handler) {
  listeners.add(handler);
  return () => listeners.delete(handler);
}

const CHANNEL_NAME = 'panhub-events-v1';
const LEADER_KEY = 'panhub-sse-leader-v1';
// 同浏览器多标签页共享一条 SSE：Safari 对同一主机只允许 6 个并发连接，
// 每个标签页各开一条 SSE 很容易把连接池占满，导致按钮请求排队、刷新也卡住。
const LEASE_TTL = 15000;
const TICK_MS = 2000;
// 服务端每 25s 发一次 ping，超过该时间没收到任何消息就判定连接已僵死并重建
const STALE_CONNECTION_MS = 70000;
const EVENT_TYPES = [
  'task.created',
  'task.updated',
  'task.log',
  'server.updated',
  'server.deleted',
  'library.synced',
];

let storeRef = null;
let runtime = null;

function applyThemeClass(mode) {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.classList.toggle('dark', mode === 'dark');
}

function setConnected(connected) {
  if (storeRef) storeRef.sseConnected = connected;
}

function dispatchLocal(type, data) {
  if (storeRef) storeRef.lastEventAt = Date.now();
  listeners.forEach((fn) => {
    try {
      fn(type, data);
    } catch (error) {
      console.error('[sse] listener error', error);
    }
  });
}

function readLease() {
  try {
    const raw = localStorage.getItem(LEADER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.id !== 'string' || typeof parsed.ts !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLease(id) {
  try {
    localStorage.setItem(LEADER_KEY, JSON.stringify({ id, ts: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

function clearLease(id) {
  try {
    const current = readLease();
    if (current?.id === id) localStorage.removeItem(LEADER_KEY);
  } catch {
    /* ignore */
  }
}

function broadcast(rt, message) {
  try {
    rt.channel?.postMessage(message);
  } catch {
    /* ignore */
  }
}

function closeEventSource(rt) {
  if (!rt.eventSource) return;
  try {
    rt.eventSource.close();
  } catch {
    /* ignore */
  }
  rt.eventSource = null;
}

function openEventSource(rt) {
  if (rt.stopped) return;
  closeEventSource(rt);
  let es;
  try {
    es = new EventSource('/api/events');
  } catch {
    setConnected(false);
    return;
  }
  rt.eventSource = es;
  rt.lastMessageAt = Date.now();

  es.addEventListener('ready', () => {
    if (rt.eventSource !== es) return;
    rt.lastMessageAt = Date.now();
    setConnected(true);
    broadcast(rt, { kind: 'state', connected: true });
  });

  es.addEventListener('ping', () => {
    if (rt.eventSource !== es) return;
    rt.lastMessageAt = Date.now();
  });

  for (const type of EVENT_TYPES) {
    es.addEventListener(type, (event) => {
      if (rt.eventSource !== es) return;
      rt.lastMessageAt = Date.now();
      let data = null;
      try {
        data = JSON.parse(event.data);
      } catch {
        data = event.data;
      }
      dispatchLocal(type, data);
      broadcast(rt, { kind: 'event', type, data });
    });
  }

  es.onerror = () => {
    if (rt.eventSource !== es) return;
    setConnected(false);
    broadcast(rt, { kind: 'state', connected: false });
  };
}

/** 当前标签页成为事件连接持有者；其他标签页通过 BroadcastChannel 接收事件 */
function becomeLeader(rt) {
  if (rt.leader || rt.stopped) return;
  rt.leader = true;
  writeLease(rt.tabId);
  openEventSource(rt);
}

function stepDown(rt) {
  if (!rt.leader) return;
  rt.leader = false;
  closeEventSource(rt);
  setConnected(false);
}

function tryLead(rt) {
  if (rt.stopped || rt.leader || !rt.sharing) return;
  const lease = readLease();
  const now = Date.now();
  if (lease && lease.id !== rt.tabId && now - lease.ts < LEASE_TTL) return;
  if (!writeLease(rt.tabId)) return;
  if (rt.claimTimer) clearTimeout(rt.claimTimer);
  rt.claimTimer = setTimeout(() => {
    rt.claimTimer = null;
    if (rt.stopped || rt.leader) return;
    const current = readLease();
    if (current?.id !== rt.tabId) return;
    rt.leader = true;
    writeLease(rt.tabId);
    openEventSource(rt);
  }, 120);
}

function attachChannel(rt) {
  if (rt.channel || typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL_NAME);
  rt.channel = channel;
  channel.onmessage = (event) => {
    const message = event.data;
    if (!message || rt.stopped) return;
    if (message.kind === 'event') {
      // 持有连接的标签页自己已经派发过
      if (!rt.leader) dispatchLocal(message.type, message.data);
    } else if (message.kind === 'state') {
      if (!rt.leader) setConnected(Boolean(message.connected));
    } else if (message.kind === 'hello') {
      if (rt.leader) broadcast(rt, { kind: 'state', connected: Boolean(storeRef?.sseConnected) });
    } else if (message.kind === 'leader-left') {
      if (!rt.leader) {
        setConnected(false);
        tryLead(rt);
      }
    }
  };
}

function tick(rt) {
  if (rt.stopped) return;
  if (!rt.sharing) {
    if (!rt.eventSource || Date.now() - rt.lastMessageAt > STALE_CONNECTION_MS) openEventSource(rt);
    return;
  }
  if (rt.leader) {
    const lease = readLease();
    if (lease && lease.id !== rt.tabId && Date.now() - lease.ts < LEASE_TTL) {
      // 其他标签页已接管（例如本页曾被休眠挂起）
      stepDown(rt);
      return;
    }
    if (!writeLease(rt.tabId)) {
      // 存储不可用时退化为单页直连
      rt.sharing = false;
      openEventSource(rt);
      return;
    }
    if (!rt.eventSource || Date.now() - rt.lastMessageAt > STALE_CONNECTION_MS) openEventSource(rt);
  } else {
    const lease = readLease();
    if (!lease || Date.now() - lease.ts > LEASE_TTL) tryLead(rt);
  }
}

function startRuntime(rt) {
  if (rt.active) return;
  rt.active = true;
  rt.stopped = false;

  if (typeof BroadcastChannel === 'undefined') {
    rt.sharing = false;
    rt.leader = true;
    openEventSource(rt);
  } else {
    rt.sharing = true;
    attachChannel(rt);
    broadcast(rt, { kind: 'hello' });
    tryLead(rt);
  }

  if (!rt.timer) rt.timer = setInterval(() => tick(rt), TICK_MS);

  if (!rt.lifecycleAttached) {
    rt.lifecycleAttached = true;
    // 页面离开时显式释放连接与租约，避免 Safari 把长连接留在连接池里
    window.addEventListener('pagehide', () => stopRuntime(rt));
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) startRuntime(rt);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || rt.stopped) return;
      if (rt.leader) {
        if (!rt.eventSource || Date.now() - rt.lastMessageAt > STALE_CONNECTION_MS) openEventSource(rt);
      } else if (rt.sharing) {
        broadcast(rt, { kind: 'hello' });
        tryLead(rt);
      }
    });
  }
}

function stopRuntime(rt) {
  if (!rt.active) return;
  rt.active = false;
  rt.stopped = true;
  if (rt.timer) {
    clearInterval(rt.timer);
    rt.timer = null;
  }
  if (rt.claimTimer) {
    clearTimeout(rt.claimTimer);
    rt.claimTimer = null;
  }
  if (rt.leader) {
    clearLease(rt.tabId);
    broadcast(rt, { kind: 'leader-left' });
  }
  rt.leader = false;
  closeEventSource(rt);
  if (rt.channel) {
    try {
      rt.channel.close();
    } catch {
      /* ignore */
    }
    rt.channel = null;
  }
  setConnected(false);
}

function createRuntime() {
  return {
    tabId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`,
    channel: null,
    eventSource: null,
    leader: false,
    sharing: false,
    active: false,
    stopped: false,
    lastMessageAt: 0,
    timer: null,
    claimTimer: null,
    lifecycleAttached: false,
  };
}

export const useAppStore = defineStore('app', {
  state: () => ({
    theme: 'light',
    sseConnected: false,
    lastEventAt: null,
    /** 全局活跃任务数，用于侧边栏徽标 */
    activeTaskCount: 0,
    /** 正在下载的下载任务数，用于侧边栏徽标 */
    activeDownloadCount: 0,
    meta: null,
  }),
  getters: {
    isDark: (state) => state.theme === 'dark',
  },
  actions: {
    initTheme() {
      const saved = localStorage.getItem('panhub-theme');
      const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      this.theme = saved || (prefersDark ? 'dark' : 'light');
      applyThemeClass(this.theme);
    },
    setTheme(mode) {
      this.theme = mode;
      localStorage.setItem('panhub-theme', mode);
      applyThemeClass(mode);
    },
    toggleTheme() {
      this.setTheme(this.theme === 'dark' ? 'light' : 'dark');
    },
    async loadMeta() {
      if (this.meta) return this.meta;
      const { api } = await import('../api/index.js');
      this.meta = await api.meta();
      return this.meta;
    },
    setActiveTaskCount(count) {
      this.activeTaskCount = Math.max(0, Number(count) || 0);
    },
    setActiveDownloadCount(count) {
      this.activeDownloadCount = Math.max(0, Number(count) || 0);
    },
    connectEvents() {
      storeRef = this;
      if (!runtime) runtime = createRuntime();
      startRuntime(runtime);
    },
    disconnectEvents() {
      if (runtime) stopRuntime(runtime);
      runtime = null;
      storeRef = null;
      this.sseConnected = false;
    },
  },
});
