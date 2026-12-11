<template>
  <div class="ph-shell">
    <aside class="ph-sidebar" :class="{ 'is-open': sidebarOpen }">
      <div class="ph-brand">
        <div class="ph-brand-mark">PH</div>
        <div class="ph-brand-text">
          <span class="ph-brand-name">PanHub</span>
          <span class="ph-brand-sub">NAS 媒体库中枢</span>
        </div>
      </div>

      <nav class="ph-nav">
        <router-link
          v-for="item in primaryNav"
          :key="item.to"
          :to="item.to"
          class="ph-nav-item"
          :class="{ 'is-active': isActive(item) }"
          @click="sidebarOpen = false"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
          <span v-if="item.badge" class="ph-nav-badge">{{ item.badge }}</span>
        </router-link>

        <div class="ph-nav-group">媒体库</div>
        <router-link
          to="/libraries"
          class="ph-nav-item"
          :class="{ 'is-active': route.path.startsWith('/libraries') }"
          @click="sidebarOpen = false"
        >
          <el-icon><Monitor /></el-icon>
          <span>全部媒体库</span>
        </router-link>
        <router-link
          :to="{ path: '/media', query: { type: 'movie' } }"
          class="ph-nav-item"
          :class="{ 'is-active': isMedia('movie') }"
          @click="sidebarOpen = false"
        >
          <el-icon><Film /></el-icon>
          <span>电影</span>
        </router-link>
        <router-link
          :to="{ path: '/media', query: { type: 'series' } }"
          class="ph-nav-item"
          :class="{ 'is-active': isMedia('series') }"
          @click="sidebarOpen = false"
        >
          <el-icon><VideoCamera /></el-icon>
          <span>电视剧</span>
        </router-link>
        <router-link
          to="/missing"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/missing' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Warning /></el-icon>
          <span>缺失剧集</span>
          <span class="ph-chip warn" style="margin-left: auto; height: 18px; font-size: 10px">P1</span>
        </router-link>

        <div class="ph-nav-group">其他</div>
        <router-link
          v-for="item in secondaryNav"
          :key="item.to"
          :to="item.to"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === item.to }"
          @click="sidebarOpen = false"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
          <span v-if="item.stage" class="ph-chip" style="margin-left: auto; height: 18px; font-size: 10px">
            {{ item.stage }}
          </span>
        </router-link>

        <router-link
          to="/tasks"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/tasks' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Tickets /></el-icon>
          <span>任务中心</span>
          <span v-if="app.activeTaskCount" class="ph-nav-badge">{{ app.activeTaskCount }}</span>
        </router-link>
        <router-link
          to="/settings"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/settings' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Setting /></el-icon>
          <span>系统设置</span>
        </router-link>
      </nav>

      <div class="ph-sidebar-footer">
        <div class="dot-row">
          <span class="ph-dot" :class="app.sseConnected ? 'online' : 'unknown'" />
          <span>{{ app.sseConnected ? '实时通道已连接' : '实时通道未连接' }}</span>
        </div>
        <span>PanHub v{{ version }} · P0</span>
      </div>
    </aside>

    <div v-if="sidebarOpen" class="ph-sidebar-mask" @click="sidebarOpen = false" />

    <div class="ph-main">
      <header class="ph-topbar">
        <button class="ph-icon-btn ph-menu-btn" type="button" aria-label="打开菜单" @click="sidebarOpen = true">
          <el-icon><Expand /></el-icon>
        </button>
        <div>
          <div class="ph-topbar-title">{{ route.meta.title || 'PanHub' }}</div>
          <div v-if="(route.meta.crumb || []).length > 1" class="ph-topbar-crumb">
            <template v-for="(item, index) in route.meta.crumb || []" :key="item">
              <span v-if="index > 0">/</span>
              <span>{{ item }}</span>
            </template>
          </div>
        </div>
        <div class="ph-spacer" />
        <div class="ph-status-pill hide-sm">
          <span class="ph-dot" :class="serverOnline > 0 ? 'online' : serversTotal ? 'offline' : 'unknown'" />
          <span>服务器 {{ serverOnline }}/{{ serversTotal }}</span>
        </div>
        <div v-if="app.activeTaskCount" class="ph-status-pill hide-sm">
          <el-icon class="is-loading"><Loading /></el-icon>
          <span>{{ app.activeTaskCount }} 个任务执行中</span>
        </div>
        <button class="ph-icon-btn" type="button" :aria-label="app.isDark ? '切换到浅色' : '切换到深色'" @click="app.toggleTheme()">
          <el-icon>
            <Sunny v-if="app.isDark" />
            <Moon v-else />
          </el-icon>
        </button>
      </header>

      <main class="ph-content">
        <router-view v-slot="{ Component }">
          <transition name="page" mode="out-in">
            <component :is="Component" />
          </transition>
        </router-view>
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import {
  Expand,
  Film,
  HomeFilled,
  Loading,
  Monitor,
  Moon,
  Refresh,
  Search,
  Setting,
  Sunny,
  Tickets,
  VideoCamera,
  Warning,
  Cloudy,
} from '@element-plus/icons-vue';
import { useAppStore, onServerEvent } from '../stores/app.js';
import { api } from '../api/index.js';

const route = useRoute();
const app = useAppStore();

const sidebarOpen = ref(false);
const serversTotal = ref(0);
const serverOnline = ref(0);
const version = computed(() => app.meta?.app?.version || '0.1.0');

const primaryNav = [{ to: '/', label: '首页', icon: HomeFilled }];
const secondaryNav = [
  { to: '/search', label: '资源搜索', icon: Search, stage: 'P2' },
  { to: '/cloud', label: '网盘管理', icon: Cloudy, stage: 'P2' },
  { to: '/follow', label: '自动追更', icon: Refresh, stage: 'P3' },
];

function isActive(item) {
  return item.to === '/' ? route.path === '/' : route.path.startsWith(item.to);
}

function isMedia(type) {
  return route.path === '/media' && (route.query.type || '') === type;
}

let unsubscribe = null;
let countTimer = null;

async function refreshServerStatus() {
  try {
    const servers = await api.servers.list();
    serversTotal.value = servers.length;
    serverOnline.value = servers.filter((item) => item.status === 'online').length;
  } catch {
    /* 顶部状态条失败不打断页面 */
  }
}

async function refreshActiveCount() {
  try {
    const result = await api.tasks.list({ status: 'active', pageSize: 1 });
    app.setActiveTaskCount(result.total);
  } catch {
    /* ignore */
  }
}

function scheduleCountRefresh() {
  if (countTimer) return;
  countTimer = setTimeout(() => {
    countTimer = null;
    refreshActiveCount();
  }, 400);
}

onMounted(async () => {
  app.initTheme();
  app.connectEvents();
  refreshServerStatus();
  refreshActiveCount();
  try {
    await app.loadMeta();
  } catch {
    /* meta 失败时使用默认版本号 */
  }
  unsubscribe = onServerEvent((type) => {
    if (type === 'server.updated' || type === 'server.deleted') refreshServerStatus();
    if (type.startsWith('task.')) scheduleCountRefresh();
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (countTimer) clearTimeout(countTimer);
});
</script>

<style scoped>
.hide-sm {
  display: inline-flex;
}
@media (max-width: 900px) {
  .hide-sm {
    display: none;
  }
}
</style>
