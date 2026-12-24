<template>
  <div>
    <PageHeader title="缺失媒体" description="缺失剧集用 TMDB 完整剧集与播出日期对比入库情况；合集缺失按合集展示还没收全的系列。">
      <template #actions>
        <span v-if="autoSyncing" class="ph-muted" style="font-size: 14.5px">自动同步中…</span>
        <el-button v-if="tab === 'series'" :loading="scanning" @click="scan">
          <el-icon><Search /></el-icon>
          <span>扫描并检测</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad tab-bar">
      <div class="type-tabs">
        <button
          type="button"
          class="type-tab"
          :class="{ 'is-active': tab === 'series' }"
          @click="switchTab('series')"
        >缺失剧集</button>
        <button
          type="button"
          class="type-tab"
          :class="{ 'is-active': tab === 'collection' }"
          @click="switchTab('collection')"
        >合集缺失</button>
      </div>
      <div class="tab-tools">
        <el-input v-model="filters.q" :placeholder="tab === 'series' ? '搜索剧名' : '搜索合集'" clearable style="width: 200px" @input="onSearch" @clear="onSearch">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="filters.sort" style="width: 150px" @change="applyFilter">
          <el-option label="缺失最多优先" value="missing" />
          <el-option label="按标题" value="title" />
          <el-option v-if="tab === 'series'" label="完整度最低优先" value="completeness" />
        </el-select>
      </div>
    </div>

    <!-- 缺失剧集 -->
    <template v-if="tab === 'series'">
      <div v-if="!configured" class="ph-card pad" style="margin-bottom: 14px">
        <EmptyState
          :icon="Warning"
          title="还没有配置 TMDB"
          description="缺失检测不能仅凭媒体服务器已有集数推算，必须用 TMDB 作为完整剧集与播出日期的来源。配置一个 API Key 就能启用。"
        >
          <template #actions>
            <el-button type="primary" @click="$router.push('/settings')">去配置 TMDB</el-button>
          </template>
        </EmptyState>
      </div>

      <template v-else>
        <div class="scan-hint ph-muted" style="font-size: 14px; margin-bottom: 10px">
          <template v-if="overview.lastScannedAt">上次检测：{{ fromNow(overview.lastScannedAt) }}</template>
          <template v-else>还没有检测过，点右上角「扫描并检测」</template>
        </div>

        <section class="ph-card" style="margin-top: 0">
          <div class="ph-card-head">
            <span class="ph-card-title"><el-icon><List /></el-icon>待补剧集</span>
            <span class="ph-muted" style="font-size: 14px">共 {{ total }} 部 · 只统计已播出且无文件的集；已转存待刷新的集不计入缺失</span>
          </div>
          <div class="ph-card-body">
            <div v-if="loading" class="ph-muted" style="padding: 12px 0">加载中…</div>
            <div v-else-if="items.length" class="poster-grid">
              <div v-for="item in items" :key="item.id" class="missing-poster-card" @click="openMediaDetail(item.id)">
                <MediaPoster :item="posterOf(item)" />
              </div>
            </div>
            <EmptyState
              v-else
              :icon="CircleCheck"
              :title="scannedOnce ? '没有缺失剧集' : '还没有检测结果'"
              :description="scannedOnce ? '当前所有已播出的剧集都已入库。' : '点击右上角「扫描并检测」，PanHub 会匹配 TMDB 并计算缺失。'"
            />
            <div v-if="items.length" class="load-more">
              <span v-if="loadingMore" class="ph-muted">加载中…</span>
              <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
              <span v-else class="ph-muted">已加载全部 {{ total }} 部</span>
            </div>
          </div>
        </section>
      </template>
    </template>

    <!-- 合集缺失 -->
    <template v-else>
      <section class="ph-card" style="margin-top: 0">
        <div class="ph-card-head">
          <span class="ph-card-title"><el-icon><Grid /></el-icon>还没收全的合集</span>
          <span class="ph-muted" style="font-size: 14px">共 {{ collectionTotal }} 个合集 · 点击查看合集详情</span>
        </div>
        <div class="ph-card-body">
          <div v-if="collectionLoading && !collectionItems.length" class="ph-muted" style="padding: 12px 0">加载中…</div>
          <div v-else-if="collectionItems.length" class="poster-grid">
            <div
              v-for="collection in collectionItems"
              :key="collection.id"
              class="collection-missing-card"
              @click="openCollectionDetail(collection.id)"
            >
              <div class="collection-missing-cover">
                <div class="collection-missing-fallback">{{ collection.name.slice(0, 2) }}</div>
                <img
                  v-if="collection.posterUrl"
                  :src="collection.posterUrl"
                  :alt="collection.name"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  @error="$event.target.style.display = 'none'"
                />
                <span class="collection-missing-badge">缺 {{ collection.missingCount }} 部</span>
              </div>
              <div class="collection-missing-meta">
                <div class="collection-missing-title" :title="collection.name">{{ collection.name }}</div>
                <div class="collection-missing-sub">
                  {{ collection.ownedCount ?? 0 }} / {{ collection.itemCount }} 部已入库
                  <template v-if="collection.pendingCount"> · 待刷新 {{ collection.pendingCount }} 部</template>
                </div>
              </div>
            </div>
          </div>
          <EmptyState
            v-else
            :icon="CircleCheck"
            title="没有缺失的合集"
            description="所有合集都已收全，或还没有合集数据。可先「从本地电影补齐合集」。"
          />
          <div v-if="collectionItems.length" class="load-more">
            <span v-if="collectionLoadingMore" class="ph-muted">加载中…</span>
            <span v-else-if="collectionHasMore" class="ph-muted">继续下滑加载更多</span>
            <span v-else class="ph-muted">已加载全部 {{ collectionTotal }} 个合集</span>
          </div>
        </div>
      </section>
    </template>

    <el-drawer v-model="drawerVisible" :title="activeItem ? `${activeItem.title} · 缺失明细` : '缺失明细'" size="min(560px, 92vw)">
      <template v-if="activeItem">
        <div class="ph-row wrap" style="gap: 6px">
          <span v-if="activeItem.missingEpisodes" class="ph-chip danger">缺失 {{ activeItem.missingEpisodes }} 集</span>
          <span v-if="(detail && detail.pendingEpisodes) || activeItem.pendingEpisodes" class="ph-chip warn">
            待刷新 {{ (detail && detail.pendingEpisodes) || activeItem.pendingEpisodes }} 集
          </span>
          <span class="ph-chip">完整度 {{ Math.round((activeItem.completeness || 0) * 100) }}%</span>
          <span v-if="activeItem.tmdbId" class="ph-chip">TMDB {{ activeItem.tmdbId }}</span>
        </div>

        <div v-if="detailLoading" class="ph-muted" style="padding: 16px 0">加载中…</div>
        <div v-else-if="detail">
          <div
            v-for="season in detail.seasons.filter((s) => s.missingEpisodeCount > 0 || s.pendingEpisodeCount > 0)"
            :key="season.seasonNumber"
            class="season-block"
          >
            <div class="season-head">
              <strong>{{ season.seasonNumber === 0 ? '特别篇' : `第 ${season.seasonNumber} 季` }}</strong>
              <span v-if="season.missingEpisodeCount" class="ph-chip warn">缺 {{ season.missingEpisodeCount }} / {{ season.airedEpisodeCount }} 集</span>
              <span v-if="season.pendingEpisodeCount" class="ph-chip">待刷新 {{ season.pendingEpisodeCount }} 集</span>
            </div>
            <div v-if="season.missing.length" class="missing-episodes">
              <div v-for="episode in season.missing" :key="`m-${episode.episodeNumber}`" class="missing-episode">
                <span class="code">{{ episodeCode(season.seasonNumber, episode.episodeNumber) }}</span>
                <span class="name">{{ episode.title || '未命名' }}</span>
                <span class="date">{{ episode.airDate || '播出日期未知' }}</span>
              </div>
            </div>
            <div v-if="season.pending.length" class="missing-episodes pending-list">
              <div v-for="episode in season.pending" :key="`p-${episode.episodeNumber}`" class="missing-episode pending-item">
                <span class="code">{{ episodeCode(season.seasonNumber, episode.episodeNumber) }}</span>
                <span class="name">{{ episode.title || '未命名' }}</span>
                <span class="ph-chip warn">已转存 · 待媒体库刷新</span>
                <span class="date">{{ episode.airDate || '播出日期未知' }}</span>
              </div>
            </div>
          </div>
          <EmptyState
            v-if="!detail.missingEpisodes && !detail.pendingEpisodes"
            title="没有缺失"
            description="该剧已播出的集都已入库。"
          />
        </div>

        <div class="ph-row wrap" style="margin-top: 16px; gap: 8px">
          <el-button @click="rescan(true)">重新检测该剧</el-button>
          <el-button @click="supplementDialog = true">补缺失集</el-button>
          <el-button type="primary" @click="openMediaDetail(activeItem.id)">打开剧集详情</el-button>
        </div>
      </template>
    </el-drawer>

    <SupplementDialog
      v-model="supplementDialog"
      :media-item-id="activeItem?.id"
      :title="activeItem?.title"
      @submitted="onSupplementSubmitted"
    />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  CircleCheck,
  Grid,
  List,
  Search,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaPoster from '../components/MediaPoster.vue';
import SupplementDialog from '../components/SupplementDialog.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { episodeCode, fromNow } from '../utils/format.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';
import { useAutoSync } from '../composables/useAutoSync.js';
import { openInNewTab } from '../utils/discoverOpen.js';

const route = useRoute();
const router = useRouter();

function openMediaDetail(id) {
  if (id) openInNewTab(router, `/media/${id}`);
}
function openCollectionDetail(id) {
  if (id) openInNewTab(router, `/collections/${id}`);
}

const tab = ref(route.query.tab === 'collection' ? 'collection' : 'series');
const syncingCollections = ref(false);

// 合集缺失（按合集展示）
const collectionItems = ref([]);
const collectionTotal = ref(0);
const collectionPage = ref(1);
const collectionPageSize = ref(24);
const collectionLoading = ref(false);
const collectionLoadingMore = ref(false);
const collectionHasMore = computed(() => collectionItems.value.length < collectionTotal.value);

const loading = ref(true);
const loadingMore = ref(false);
const scanning = ref(false);
const configured = ref(false);
const overview = reactive({
  missingEpisodes: 0,
  seriesWithMissing: 0,
  seriesTotal: 0,
  airedEpisodes: 0,
  unmatchedSeries: 0,
  lastScannedAt: null,
});
const items = ref([]);
const total = ref(0);
const scannedOnce = ref(false);
const filters = reactive({ q: '', sort: 'missing', page: 1, pageSize: 20 });
const drawerVisible = ref(false);
const activeItem = ref(null);
const detail = ref(null);
const detailLoading = ref(false);
const supplementDialog = ref(false);

function switchTab(next) {
  tab.value = next;
  router.replace({ path: '/missing', query: next === 'collection' ? { tab: 'collection' } : {} });
  if (next === 'collection') {
    if (!collectionItems.value.length) loadCollections();
    autoSyncCollections();
  }
}

function refresh() {
  if (tab.value === 'series') load();
  else loadCollections();
}

/** 缺失剧集 API 的 item 适配成 MediaPoster 需要的结构（与影视库同一封面组件） */
function posterOf(item) {
  return {
    id: item.id,
    title: item.title,
    year: item.year,
    type: 'series',
    posterUrl: item.posterUrl,
    overview: item.overview || '',
    genres: item.genres || [],
    seasonCount: item.seasonCount,
    episodeCount: item.availableEpisodes,
    missingEpisodeCount: item.missingEpisodes,
    pendingEpisodeCount: item.pendingEpisodes || 0,
  };
}

// 列表内容摘要：静默刷新时内容没变就不替换数组，避免封面/卡片整片重渲染闪烁
let collectionDigest = '';
function setCollectionsIfChanged(next) {
  const digest = JSON.stringify(next);
  if (digest === collectionDigest) return;
  collectionDigest = digest;
  collectionItems.value = next;
}

async function loadCollections({ append = false, silent = false } = {}) {
  if (append) collectionLoadingMore.value = true;
  else if (!silent) collectionLoading.value = true;
  try {
    const result = await api.movieCollections.list({
      onlyMissing: 'true',
      q: filters.q || undefined,
      sort: filters.sort === 'completeness' ? 'missing' : filters.sort,
      page: silent ? 1 : collectionPage.value,
      pageSize: silent ? Math.min(100, Math.max(collectionPageSize.value, collectionItems.value.length)) : collectionPageSize.value,
    });
    if (append) {
      const seen = new Set(collectionItems.value.map((item) => item.id));
      const merged = collectionItems.value.slice();
      for (const item of result.items || []) if (!seen.has(item.id)) merged.push(item);
      setCollectionsIfChanged(merged);
    } else {
      setCollectionsIfChanged(result.items || []);
    }
    collectionTotal.value = result.total || 0;
  } catch (error) {
    if (!silent) ElMessage.error(error.message);
    if (!append && !silent) {
      setCollectionsIfChanged([]);
      collectionTotal.value = 0;
    }
  } finally {
    collectionLoading.value = false;
    collectionLoadingMore.value = false;
  }
}

function loadMoreCollections() {
  if (collectionLoading.value || collectionLoadingMore.value || !collectionHasMore.value) return;
  collectionPage.value += 1;
  loadCollections({ append: true });
}

useInfiniteScroll({
  loading: computed(() => tab.value === 'collection' && (collectionLoading.value || collectionLoadingMore.value)),
  hasMore: computed(() => tab.value === 'collection' && collectionHasMore.value),
  onLoadMore: loadMoreCollections,
});

async function syncCollections({ silent = false } = {}) {
  if (syncingCollections.value) return;
  syncingCollections.value = true;
  try {
    const result = await api.movieCollections.syncFromLibrary();
    if (!silent) {
      ElMessage.success(
        result.deduplicated
          ? '已有补齐任务在排队，可在任务中心查看进度'
          : '已开始扫描本地电影并补齐合集归属，可在任务中心查看进度',
      );
    }
    setTimeout(() => {
      collectionPage.value = 1;
      loadCollections();
    }, 4000);
  } catch (error) {
    if (!silent) ElMessage.error(error.message);
  } finally {
    syncingCollections.value = false;
  }
}

// 进入合集页自动从本地电影补齐合集；每天只自动触发一次，避免反复入队全量刷新
const AUTO_SYNC_KEY = 'panhub-collection-auto-sync-date';
function autoSyncCollections() {
  const today = new Date().toISOString().slice(0, 10);
  let last = null;
  try { last = localStorage.getItem(AUTO_SYNC_KEY); } catch { /* 无 localStorage 则每次进入都尝试（后端幂等） */ }
  if (last === today) return;
  try { localStorage.setItem(AUTO_SYNC_KEY, today); } catch { /* ignore */ }
  syncCollections({ silent: true });
}

let searchTimer = null;
function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filters.page = 1;
    applyFilter();
  }, 320);
}

// 列表内容摘要：静默刷新时内容没变就不替换数组，避免封面/卡片整片重渲染闪烁
let itemsDigest = '';
function setItemsIfChanged(next) {
  const digest = JSON.stringify(next);
  if (digest === itemsDigest) return;
  itemsDigest = digest;
  items.value = next;
}

async function load({ append = false, silent = false } = {}) {
  if (append) loadingMore.value = true;
  else if (!silent) loading.value = true;
  try {
    const meta = await api.metadata.status();
    configured.value = meta.configured;
    if (!meta.configured) {
      setItemsIfChanged([]);
      total.value = 0;
      return;
    }
    const page = silent ? 1 : filters.page;
    const pageSize = silent
      ? Math.min(100, Math.max(filters.pageSize, items.value.length))
      : filters.pageSize;
    const [ov, list] = await Promise.all([
      append ? Promise.resolve(overview) : api.missing.overview(),
      api.missing.list({ q: filters.q || undefined, sort: filters.sort, page, pageSize }),
    ]);
    if (!append) Object.assign(overview, ov);
    if (append) {
      const seen = new Set(items.value.map((item) => item.id));
      const merged = items.value.slice();
      for (const item of list.items) if (!seen.has(item.id)) merged.push(item);
      setItemsIfChanged(merged);
    } else {
      setItemsIfChanged(list.items || []);
    }
    total.value = list.total;
    scannedOnce.value = Boolean(overview.lastScannedAt);
  } catch (error) {
    if (!silent) ElMessage.error(error.message);
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

const hasMore = computed(() => items.value.length < total.value);

function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  filters.page += 1;
  load({ append: true });
}

useInfiniteScroll({
  loading: computed(() => loading.value || loadingMore.value),
  hasMore,
  onLoadMore: loadMore,
});

// 进入页面自动同步；完成后按当前 tab/筛选刷新，合集 tab 同时刷新合集缺失
const { trigger: triggerAutoSync, syncing: autoSyncing } = useAutoSync(() => {
  load();
  if (tab.value === 'collection') loadCollections();
});

function applyFilter() {
  if (tab.value === 'collection') {
    collectionPage.value = 1;
    loadCollections();
  } else {
    load();
  }
}

async function scan() {
  scanning.value = true;
  try {
    const result = await api.missing.scan({});
    ElMessage.success(result.deduplicated ? '已有检测任务在执行' : '检测任务已入队，可在任务中心查看进度');
    await load();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    scanning.value = false;
  }
}

async function rescan(force) {
  try {
    await api.metadata.scan({ force, ids: activeItem.value ? [activeItem.value.id] : null });
    ElMessage.success('已排队刷新该剧元数据');
  } catch (error) {
    ElMessage.error(error.message);
  }
}

function onSupplementSubmitted(result) {
  ElMessage.success(result.deduplicated ? '已有补集任务在执行' : '补集任务已入队，可在任务中心查看进度');
}

async function openDetail(item) {
  activeItem.value = item;
  detail.value = null;
  drawerVisible.value = true;
  detailLoading.value = true;
  try {
    detail.value = await api.missing.detail(item.id);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    detailLoading.value = false;
  }
}

watch(
  () => route.query.tab,
  (value) => {
    tab.value = value === 'collection' ? 'collection' : 'series';
    if (tab.value === 'collection') {
      if (!collectionItems.value.length) loadCollections();
      autoSyncCollections();
    }
  },
);

let unsubscribe = null;
let timer = null;
/** 后台事件触发的刷新：静默进行，不显示「加载中」占位、不重渲染未变化的卡片 */
function scheduleRefresh(delay = 1200) {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (tab.value === 'series') load({ silent: true });
    else loadCollections({ silent: true });
  }, delay);
}

// 可能影响缺失/合集数据的任务类型；其他任务（如纯转存、搜索）的进度更新不触发刷新
const RELATIVE_TASK_TYPES = new Set([
  'missing.scan', 'metadata.scan', 'library.sync', 'ingest.run', 'organize.run', 'follow.supplement', 'follow.supplement.oneshot', 'download.run',
]);
const ACTIVE_TASK_STATUS = new Set(['pending', 'running', 'syncing', 'organizing']);

onMounted(() => {
  load();
  if (tab.value === 'collection') {
    loadCollections();
    autoSyncCollections();
  }
  triggerAutoSync();
  unsubscribe = onServerEvent((type, data) => {
    if (type === 'library.synced') {
      scheduleRefresh(500);
      return;
    }
    if (type !== 'task.updated') return;
    const taskType = data?.type;
    if (taskType && !RELATIVE_TASK_TYPES.has(taskType)) return;
    const active = ACTIVE_TASK_STATUS.has(data?.status);
    // 运行中的进度更新只做低频静默刷新；任务结束（完成/失败/取消）时尽快静默刷新一次
    scheduleRefresh(active ? 3000 : 300);
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
});
</script>

<style scoped>
.tab-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.tab-tools {
  display: flex;
  align-items: center;
  gap: 10px;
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
.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 14px 16px;
}
/* 缺失剧集：与影视库同一封面组件 */
.missing-poster-card {
  cursor: pointer;
}

/* 缺失合集：一个合集一张封面 */
.collection-missing-card {
  cursor: pointer;
  border: 1px solid var(--ph-border);
  border-radius: var(--ph-radius-sm);
  overflow: hidden;
  background: var(--ph-panel);
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
}
.collection-missing-card:hover {
  transform: translateY(-3px);
  border-color: var(--ph-accent);
  box-shadow: var(--ph-shadow);
}
.collection-missing-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  overflow: hidden;
  background: linear-gradient(135deg, var(--ph-panel-3), var(--ph-panel-2));
}
.collection-missing-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.collection-missing-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 24px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.collection-missing-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  background: var(--ph-danger);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  border-radius: 6px;
  padding: 2px 7px;
}
.collection-missing-meta {
  padding: 9px 10px 10px;
  color: var(--ph-text);
}
.collection-missing-title {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.collection-missing-sub {
  margin-top: 3px;
  font-size: 14px;
  color: var(--ph-text-3);
}
.load-more {
  display: flex;
  justify-content: center;
  padding: 14px 16px 4px;
  font-size: 14.5px;
}
.season-block {
  margin-top: 16px;
}
.season-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.missing-episodes {
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  overflow: hidden;
}
.missing-episode {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  font-size: 14.5px;
  border-bottom: 1px solid var(--ph-border);
  background: var(--ph-panel-2);
}
.missing-episode:last-child {
  border-bottom: none;
}
.missing-episode .code {
  font-family: var(--ph-mono);
  color: var(--ph-danger);
  font-weight: 600;
  flex: none;
}
.missing-episode .name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.missing-episode .date {
  color: var(--ph-text-3);
  flex: none;
}
</style>
