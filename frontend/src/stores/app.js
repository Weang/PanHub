import { defineStore } from 'pinia';

const listeners = new Set();
let eventSource = null;

/**
 * 订阅后端 SSE 事件。返回取消订阅函数。
 * @param {(type: string, data: any) => void} handler
 */
export function onServerEvent(handler) {
  listeners.add(handler);
  return () => listeners.delete(handler);
}

function applyThemeClass(mode) {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.classList.toggle('dark', mode === 'dark');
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
      if (eventSource) return;
      eventSource = new EventSource('/api/events');
      eventSource.addEventListener('ready', () => {
        this.sseConnected = true;
      });
      const types = [
        'task.created',
        'task.updated',
        'task.log',
        'server.updated',
        'server.deleted',
        'library.synced',
      ];
      for (const type of types) {
        eventSource.addEventListener(type, (event) => {
          let data = null;
          try {
            data = JSON.parse(event.data);
          } catch {
            data = event.data;
          }
          this.lastEventAt = Date.now();
          listeners.forEach((fn) => {
            try {
              fn(type, data);
            } catch (error) {
              console.error('[sse] listener error', error);
            }
          });
        });
      }
      eventSource.onerror = () => {
        this.sseConnected = false;
      };
    },
    disconnectEvents() {
      if (eventSource) eventSource.close();
      eventSource = null;
      this.sseConnected = false;
    },
  },
});
