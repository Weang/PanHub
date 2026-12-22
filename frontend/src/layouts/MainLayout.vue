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

        <div class="ph-nav-group">影视</div>
        <router-link
          to="/media"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/media' || route.path.startsWith('/media/') || route.path.startsWith('/collections') }"
          @click="sidebarOpen = false"
        >
          <el-icon><Film /></el-icon>
          <span>媒体库</span>
        </router-link>
        <router-link
          to="/online"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/online' || route.path.startsWith('/online/') }"
          @click="sidebarOpen = false"
        >
          <el-icon><Compass /></el-icon>
          <span>在线影视</span>
        </router-link>
        <router-link
          to="/resource-search"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/resource-search' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Search /></el-icon>
          <span>搜索资源</span>
        </router-link>

        <div class="ph-nav-group">媒体管理</div>
        <router-link
          to="/missing"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/missing' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Warning /></el-icon>
          <span>缺失媒体</span>
        </router-link>
        <router-link
          to="/follow"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/follow' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Refresh /></el-icon>
          <span>自动追更</span>
        </router-link>
        <router-link
          to="/reservations"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/reservations' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Calendar /></el-icon>
          <span>预定影视</span>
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
          <span v-if="item.stage" class="ph-chip" style="margin-left: auto; height: 18px; font-size: 14.5px">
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
          to="/downloads"
          class="ph-nav-item"
          :class="{ 'is-active': route.path === '/downloads' }"
          @click="sidebarOpen = false"
        >
          <el-icon><Download /></el-icon>
          <span>下载管理</span>
          <span v-if="app.activeDownloadCount" class="ph-nav-badge">{{ app.activeDownloadCount }}</span>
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
        <span>PanHub v{{ version }}</span>
      </div>
    </aside>

    <div v-if="sidebarOpen" class="ph-sidebar-mask" @click="sidebarOpen = false" />

    <div class="ph-main">
      <main class="ph-content">
        <router-view v-slot="{ Component }">
          <transition name="page" mode="out-in">
            <!-- 只缓存榜单列表页：进详情再返回时不重新加载、不丢筛选与页码 -->
            <KeepAlive :include="['DiscoverListView']">
              <component :is="Component" />
            </KeepAlive>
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
  Calendar,
  Cloudy,
  Compass,
  Download,
  Film,
  HomeFilled,
  Refresh,
  Search,
  Setting,
  Tickets,
  Warning,
} from '@element-plus/icons-vue';
import { useAppStore, onServerEvent } from '../stores/app.js';
import { api } from '../api/index.js';

const route = useRoute();
const app = useAppStore();

const sidebarOpen = ref(false);
const version = computed(() => app.meta?.app?.version || '0.1.0');

const primaryNav = [{ to: '/', label: '首页', icon: HomeFilled }];
const secondaryNav = [
  { to: '/cloud', label: '网盘管理', icon: Cloudy },
];

function isActive(item) {
  return item.to === '/' ? route.path === '/' : route.path.startsWith(item.to);
}

let unsubscribe = null;
let countTimer = null;

async function refreshActiveCount() {
  try {
    const [tasks, downloads] = await Promise.all([
      api.tasks.list({ status: 'active', pageSize: 1 }).catch(() => null),
      api.downloads.activeCount().catch(() => null),
    ]);
    if (tasks) app.setActiveTaskCount(tasks.total);
    if (downloads) app.setActiveDownloadCount(downloads.count);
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
  refreshActiveCount();
  try {
    await app.loadMeta();
  } catch {
    /* meta 失败时使用默认版本号 */
  }
  unsubscribe = onServerEvent((type) => {
    if (type.startsWith('task.')) scheduleCountRefresh();
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (countTimer) clearTimeout(countTimer);
});
</script>
