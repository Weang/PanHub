<template>
  <div>
    <PageHeader title="缺失媒体" description="缺失剧集用 TMDB 完整剧集与播出日期对比入库情况；合集缺失按合集展示还没收全的系列。">
      <template #actions>
        <el-button :loading="loading" @click="refresh">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
        <el-button v-if="tab === 'series'" :loading="scanning" @click="scan">
          <el-icon><Search /></el-icon>
          <span>扫描并检测</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad" style="margin-bottom: 14px">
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
        <div class="ph-grid cols-4">
          <StatCard label="缺失剧集（集）" :value="overview.missingEpisodes" foot="已播出但没有文件" :icon="Warning" tone="danger" format />
          <StatCard label="涉及剧集（部）" :value="overview.seriesWithMissing" :foot="`共 ${overview.seriesTotal} 部剧`" :icon="VideoCamera" format />
          <StatCard
            label="已播出集数"
            :value="overview.airedEpisodes"
            :foot="overview.airedEpisodes ? `整体完整度 ${overallCompleteness}` : '暂无元数据'"
            :icon="CircleCheck"
            tone="success"
            format
          />
          <StatCard
            label="未匹配 TMDB"
            :value="overview.unmatchedSeries"
            :foot="overview.unmatchedSeries ? '这些剧无法判断缺失' : '全部已匹配'"
            :icon="QuestionFilled"
            tone="warn"
            format
          />
        </div>

        <div class="ph-card pad filter-bar" style="margin-top: 14px">
          <el-input v-model="filters.q" placeholder="搜索剧名" clearable style="width: 220px" @input="onSearch" @clear="onSearch">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-select v-model="filters.sort" style="width: 160px" @change="applyFilter">
            <el-option label="缺失最多优先" value="missing" />
            <el-option label="完整度最低优先" value="completeness" />
            <el-option label="按标题" value="title" />
          </el-select>
          <div class="ph-spacer" />
          <span class="ph-muted" style="font-size: 12px">
            <template v-if="overview.lastScannedAt">上次检测：{{ fromNow(overview.lastScannedAt) }}</template>
            <template v-else>还没有检测过，点右上角「扫描并检测」</template>
          </span>
        </div>

        <section class="ph-card" style="margin-top: 14px">
          <div class="ph-card-head">
            <span class="ph-card-title"><el-icon><List /></el-icon>待补剧集</span>
            <span class="ph-muted" style="font-size: 12px">共 {{ total }} 部 · 只统计已播出且无文件的集</span>
          </div>
          <div class="ph-card-body">
            <div v-if="loading" class="ph-muted" style="padding: 12px 0">加载中…</div>
            <div v-else-if="items.length" class="poster-grid">
              <div v-for="item in items" :key="item.id" class="missing-poster-card" @click="$router.push(`/media/${item.id}`)">
                <MediaPoster :item="posterOf(item)" />
                <div class="missing-cover-info">
                  <span class="ph-chip danger">缺 {{ item.missingEpisodes }} 集</span>
                  <span v-if="item.missingSeasons" class="ph-chip warn">
                    {{ item.missingSeasonNumbers.map((n) => (n === 0 ? '特别篇' : `S${String(n).padStart(2, '0')}`)).join(' / ') }}
                  </span>
                  <span class="ph-spacer" />
                  <el-button size="small" link type="primary" @click.stop="openDetail(item)">看缺失</el-button>
                </div>
                <el-progress
                  class="missing-cover-progress"
                  :percentage="Math.round((item.completeness || 0) * 100)"
                  :stroke-width="5"
                  :show-text="false"
                  :status="item.missingEpisodes ? 'warning' : 'success'"
                />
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
      <div class="ph-card pad" style="margin-bottom: 14px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
        <span class="ph-muted" style="font-size: 12.5px">
          TMDB 合集里有、但本地还没入库的影片。先「从本地电影补齐合集」，再刷新即可发现更多合集缺失。
        </span>
        <span class="ph-spacer" />
        <el-button :loading="syncingCollections" @click="syncCollections">
          <el-icon><MagicStick /></el-icon>
          <span>从本地电影补齐合集</span>
        </el-button>
      </div>
      <section class="ph-card" style="margin-top: 0">
        <div class="ph-card-head">
          <span class="ph-card-title"><el-icon><Grid /></el-icon>还没收全的合集</span>
          <span class="ph-muted" style="font-size: 12px">共 {{ collectionTotal }} 个合集 · 点击查看合集详情</span>
        </div>
        <div class="ph-card-body">
          <div v-if="collectionLoading && !collectionItems.length" class="ph-muted" style="padding: 12px 0">加载中…</div>
          <div v-else-if="collectionItems.length" class="poster-grid">
            <div
              v-for="collection in collectionItems"
              :key="collection.id"
              class="collection-missing-card"
              @click="$router.push(`/collections/${collection.id}`)"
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
                <div class="collection-missing-sub">{{ collection.ownedCount ?? 0 }} / {{ collection.itemCount }} 部已入库</div>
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
          <span class="ph-chip danger">缺失 {{ activeItem.missingEpisodes }} 集</span>
          <span class="ph-chip">完整度 {{ Math.round((activeItem.completeness || 0) * 100) }}%</span>
          <span v-if="activeItem.tmdbId" class="ph-chip">TMDB {{ activeItem.tmdbId }}</span>
        </div>

        <div v-if="detailLoading" class="ph-muted" style="padding: 16px 0">加载中…</div>
        <div v-else-if="detail">
          <div v-for="season in detail.seasons.filter((s) => s.missingEpisodeCount > 0)" :key="season.seasonNumber" class="season-block">
            <div class="season-head">
              <strong>{{ season.seasonNumber === 0 ? '特别篇' : `第 ${season.seasonNumber} 季` }}</strong>
              <span class="ph-chip warn">缺 {{ season.missingEpisodeCount }} / {{ season.airedEpisodeCount }} 集</span>
            </div>
            <div class="missing-episodes">
              <div v-for="episode in season.missing" :key="episode.episodeNumber" class="missing-episode">
                <span class="code">{{ episodeCode(season.seasonNumber, episode.episodeNumber) }}</span>
                <span class="name">{{ episode.title || '未命名' }}</span>
                <span class="date">{{ episode.airDate || '播出日期未知' }}</span>
              </div>
            </div>
          </div>
          <EmptyState v-if="!detail.missingEpisodes" title="没有缺失" description="该剧已播出的集都已入库。" />
        </div>

        <div class="ph-row wrap" style="margin-top: 16px; gap: 8px">
          <el-button @click="rescan(true)">重新检测该剧</el-button>
          <el-button :loading="supplementing" @click="supplement(activeItem.id)">自动补集</el-button>
          <el-button type="primary" @click="$router.push(`/media/${activeItem.id}`)">打开剧集详情</el-button>
        </div>
      </template>
    </el-drawer>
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
  MagicStick,
  QuestionFilled,
  Refresh,
  Search,
  VideoCamera,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaPoster from '../components/MediaPoster.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { episodeCode, fromNow } from '../utils/format.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';

const route = useRoute();
const router = useRouter();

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
const supplementing = ref(false);

const overallCompleteness = computed(() => {
  if (!overview.airedEpisodes) return '—';
  const available = overview.airedEpisodes - overview.missingEpisodes;
  return `${Math.round((available / overview.airedEpisodes) * 100)}%`;
});

function switchTab(next) {
  tab.value = next;
  router.replace({ path: '/missing', query: next === 'collection' ? { tab: 'collection' } : {} });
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
    seasonCount: item.seasonCount,
    episodeCount: item.availableEpisodes,
    missingEpisodeCount: item.missingEpisodes,
  };
}

async function loadCollections({ append = false } = {}) {
  if (append) collectionLoadingMore.value = true;
  else collectionLoading.value = true;
  try {
    const result = await api.movieCollections.list({
      onlyMissing: 'true',
      page: collectionPage.value,
      pageSize: collectionPageSize.value,
    });
    if (append) {
      const seen = new Set(collectionItems.value.map((item) => item.id));
      for (const item of result.items || []) if (!seen.has(item.id)) collectionItems.value.push(item);
    } else {
      collectionItems.value = result.items || [];
    }
    collectionTotal.value = result.total || 0;
  } catch (error) {
    ElMessage.error(error.message);
    if (!append) {
      collectionItems.value = [];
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

async function syncCollections() {
  syncingCollections.value = true;
  try {
    const result = await api.movieCollections.syncFromLibrary();
    ElMessage.success(
      result.deduplicated
        ? '已有补齐任务在排队，可在任务中心查看进度'
        : '已开始扫描本地电影并补齐合集归属，可在任务中心查看进度',
    );
    setTimeout(() => {
      collectionPage.value = 1;
      loadCollections();
    }, 4000);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    syncingCollections.value = false;
  }
}

let searchTimer = null;
function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filters.page = 1;
    applyFilter();
  }, 320);
}

async function load({ append = false } = {}) {
  if (append) loadingMore.value = true;
  else loading.value = true;
  try {
    const meta = await api.metadata.status();
    configured.value = meta.configured;
    if (!meta.configured) {
      items.value = [];
      total.value = 0;
      return;
    }
    const [ov, list] = await Promise.all([
      append ? Promise.resolve(overview) : api.missing.overview(),
      api.missing.list({ q: filters.q || undefined, sort: filters.sort, page: filters.page, pageSize: filters.pageSize }),
    ]);
    if (!append) Object.assign(overview, ov);
    if (append) {
      const seen = new Set(items.value.map((item) => item.id));
      for (const item of list.items) if (!seen.has(item.id)) items.value.push(item);
    } else {
      items.value = list.items;
    }
    total.value = list.total;
    scannedOnce.value = Boolean(overview.lastScannedAt);
  } catch (error) {
    if (!append) ElMessage.error(error.message);
    else ElMessage.error(error.message);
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

function applyFilter() {
  load();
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

async function supplement(mediaItemId) {
  supplementing.value = true;
  try {
    const result = await api.follow.supplement({ mediaItemId });
    ElMessage.success(result.deduplicated ? '已有补集任务在执行' : '补集任务已入队，可在任务中心查看进度');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    supplementing.value = false;
  }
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
    if (tab.value === 'collection' && !collectionItems.value.length) loadCollections();
  },
);

let unsubscribe = null;
let timer = null;
function scheduleRefresh() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    load();
  }, 800);
}

onMounted(() => {
  load();
  if (tab.value === 'collection') loadCollections();
  unsubscribe = onServerEvent((type) => {
    if (type === 'task.updated' || type === 'library.synced') scheduleRefresh();
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
});
</script>

<style scoped>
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
  font-size: 15px;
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
/* 缺失剧集：与影视库同一封面组件 + 缺集信息 */
.missing-poster-card {
  cursor: pointer;
}
.missing-cover-info {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.missing-cover-progress {
  margin-top: 6px;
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
  font-size: 22px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.collection-missing-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  background: var(--ph-danger);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  border-radius: 6px;
  padding: 2px 7px;
}
.collection-missing-meta {
  padding: 9px 10px 10px;
  color: var(--ph-text);
}
.collection-missing-title {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.collection-missing-sub {
  margin-top: 3px;
  font-size: 11px;
  color: var(--ph-text-3);
}
.load-more {
  display: flex;
  justify-content: center;
  padding: 14px 16px 4px;
  font-size: 12.5px;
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
  font-size: 12.5px;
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
