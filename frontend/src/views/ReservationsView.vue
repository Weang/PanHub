<template>
  <div>
    <PageHeader title="预定影视" description="管理已预定的剧集和电影：上映或开播后自动搜寻入库，剧集还会自动建立追更规则。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad tab-bar">
      <div class="type-tabs">
        <button
          v-for="tab in tabs"
          :key="tab.value"
          type="button"
          class="type-tab"
          :class="{ 'is-active': activeTab === tab.value }"
          @click="switchTab(tab.value)"
        >{{ tab.label }}</button>
      </div>
      <span class="ph-muted" style="font-size: 14.5px">共 {{ visibleItems.length }} 条</span>
    </div>

    <div v-if="loading" class="ph-card pad ph-muted" style="font-size: 15px">加载中…</div>
    <div v-else-if="error" class="ph-card pad">
      <EmptyState :icon="Warning" title="预定列表加载失败" :description="error">
        <template #actions><el-button type="primary" @click="load">重试</el-button></template>
      </EmptyState>
    </div>
    <EmptyState
      v-else-if="!visibleItems.length"
      :icon="Calendar"
      :title="activeTab === 'all' ? '还没有预定' : activeTab === 'series' ? '没有预定的剧集' : '没有预定的电影'"
      description="在影视详情里点「预定」，上映或开播后 PanHub 会自动搜寻入库。"
    >
      <template #actions><el-button type="primary" @click="$router.push('/online')">去发现影视</el-button></template>
    </EmptyState>

    <div v-else class="poster-grid">
      <div v-for="item in visibleItems" :key="item.id" class="reservation-card">
        <MediaPoster :item="posterOf(item)" hide-season-info @click="openDetail(item)" />
        <div v-if="statusOf(item.status).label" class="reservation-status">
          <el-tag :type="tagTypeOf(item.status)" size="small" effect="dark">
            {{ statusOf(item.status).label }}
          </el-tag>
        </div>
        <div v-if="item.lastError" class="reservation-error" :title="item.lastError">{{ item.lastError }}</div>
        <div class="reservation-actions">
          <el-button size="small" type="danger" plain :loading="cancellingId === item.id" @click="cancel(item)">取消预定</el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Calendar, Refresh, Warning } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaPoster from '../components/MediaPoster.vue';
import { api } from '../api/index.js';
import {
  buildReservationQuery,
  filterReservations,
  parseReservationType,
  reservationPoster,
  reservationStatus,
  reservationTagType,
  RESERVATION_TABS,
} from '../utils/reservationView.js';
import { openInNewTab } from '../utils/discoverOpen.js';

const route = useRoute();
const router = useRouter();

const tabs = RESERVATION_TABS;
const activeTab = ref(parseReservationType(route.query));
const items = ref([]);
const loading = ref(true);
const error = ref('');
const cancellingId = ref(null);

const visibleItems = computed(() => filterReservations(items.value, activeTab.value));
const statusOf = (status) => reservationStatus(status);
const posterOf = (item) => reservationPoster(item);
const tagTypeOf = (status) => reservationTagType(status);

watch(
  () => route.query.type,
  (value) => { activeTab.value = parseReservationType({ type: value }); },
);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const result = await api.reservations.list();
    items.value = Array.isArray(result?.items) ? result.items : [];
  } catch (err) {
    error.value = err?.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

function switchTab(value) {
  if (activeTab.value === value) return;
  router.replace({ query: buildReservationQuery(value) });
}

function openDetail(item) {
  if (!item?.tmdbId) return;
  const type = item.type === 'series' ? 'series' : 'movie';
  openInNewTab(router, `/media/tmdb/${type}/${item.tmdbId}`);
}

async function cancel(item) {
  if (cancellingId.value !== null) return;
  try {
    await ElMessageBox.confirm(`取消「${item.title || '该影视'}」的预定？`, '取消预定', {
      type: 'warning',
      confirmButtonText: '取消预定',
      cancelButtonText: '保留',
    });
  } catch {
    return;
  }
  cancellingId.value = item.id;
  try {
    await api.reservations.cancel(item.id);
    ElMessage.success('已取消预定');
    await load();
  } catch (err) {
    ElMessage.error(err?.message || '取消预定失败');
  } finally {
    cancellingId.value = null;
  }
}

onMounted(load);
</script>

<style scoped>
/* 顶部 tab：与缺失媒体页保持一致的胶囊切换样式 */
.tab-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.type-tabs {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--ph-panel-3);
  gap: 2px;
}
.type-tab {
  border: none;
  background: transparent;
  color: var(--ph-text-2);
  font-size: 17px;
  font-weight: 500;
  padding: 7px 18px;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.type-tab:hover {
  color: var(--ph-text);
}
.type-tab.is-active {
  background: var(--ph-panel);
  color: var(--ph-accent);
  box-shadow: var(--ph-shadow-sm);
  font-weight: 600;
}
/* 海报墙：与追更页、缺失媒体页同款 6 列海报（.poster-grid 全局定义，窄屏逐级递减） */
.reservation-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.reservation-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 14px;
}
.reservation-status .el-tag { height: 20px; font-size: 14px; }
.reservation-error { color: var(--ph-danger); font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reservation-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.reservation-actions .el-button { margin: 0; padding: 5px 8px; font-size: 14px; }
</style>
