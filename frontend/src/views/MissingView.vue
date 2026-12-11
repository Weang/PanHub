<template>
  <div>
    <PageHeader title="缺失剧集" description="用 TMDB 的完整剧集与播出日期，对比媒体库实际入库情况；只把「已播出」的缺失算进来。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
        <el-button :loading="scanning" @click="scan">
          <el-icon><Search /></el-icon>
          <span>扫描并检测</span>
        </el-button>
      </template>
    </PageHeader>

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
          <div v-else-if="items.length" class="missing-list">
            <article v-for="item in items" :key="item.id" class="missing-row">
              <div class="missing-poster" @click="$router.push(`/media/${item.id}`)">
                <img
                  v-if="item.posterUrl && !brokenPosters[item.id]"
                  :src="item.posterUrl"
                  :alt="item.title"
                  loading="lazy"
                  @error="brokenPosters[item.id] = true"
                />
                <span v-else>{{ item.title.slice(0, 2) }}</span>
              </div>
              <div class="missing-main">
                <div class="missing-title" @click="$router.push(`/media/${item.id}`)">
                  {{ item.title }}
                  <span class="ph-chip">{{ item.year || '年份未知' }}</span>
                  <span v-if="item.inProduction" class="ph-chip accent">连载中</span>
                  <span v-if="item.missingSeasons" class="ph-chip warn">
                    {{ item.missingSeasonNumbers.map((n) => (n === 0 ? '特别篇' : `S${String(n).padStart(2, '0')}`)).join(' / ') }}
                  </span>
                </div>
                <div class="missing-sub">
                  已播出 {{ item.airedEpisodes }} 集 · 已入库 {{ item.availableEpisodes }} 集 ·
                  缺失 <b class="danger">{{ item.missingEpisodes }}</b> 集
                  <template v-if="item.nextEpisodeAirDate"> · 下一集 {{ item.nextEpisodeAirDate }}</template>
                </div>
                <div class="missing-progress">
                  <el-progress
                    :percentage="Math.round((item.completeness || 0) * 100)"
                    :stroke-width="6"
                    :status="item.missingEpisodes ? 'warning' : 'success'"
                  />
                </div>
              </div>
              <div class="missing-actions">
                <el-button size="small" @click="openDetail(item)">查看缺失</el-button>
                <router-link :to="`/media/${item.id}`">
                  <el-button size="small" type="primary" plain>剧集详情</el-button>
                </router-link>
              </div>
            </article>
          </div>
          <EmptyState
            v-else
            :icon="CircleCheck"
            :title="scannedOnce ? '没有缺失剧集' : '还没有检测结果'"
            :description="scannedOnce ? '当前所有已播出的剧集都已入库。' : '点击右上角「扫描并检测」，PanHub 会匹配 TMDB 并计算缺失。'"
          />
        </div>
        <div v-if="total > filters.pageSize" class="pager">
          <el-pagination
            v-model:current-page="filters.page"
            :page-size="filters.pageSize"
            :total="total"
            layout="prev, pager, next"
            background
            @current-change="applyFilter"
          />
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
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  CircleCheck,
  List,
  QuestionFilled,
  Refresh,
  Search,
  VideoCamera,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { episodeCode, fromNow } from '../utils/format.js';

const loading = ref(true);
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
const brokenPosters = reactive({});

const overallCompleteness = computed(() => {
  if (!overview.airedEpisodes) return '—';
  const available = overview.airedEpisodes - overview.missingEpisodes;
  return `${Math.round((available / overview.airedEpisodes) * 100)}%`;
});

let searchTimer = null;
function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filters.page = 1;
    applyFilter();
  }, 320);
}

async function load() {
  loading.value = true;
  try {
    const meta = await api.metadata.status();
    configured.value = meta.configured;
    if (!meta.configured) {
      items.value = [];
      total.value = 0;
      return;
    }
    const [ov, list] = await Promise.all([
      api.missing.overview(),
      api.missing.list({ q: filters.q || undefined, sort: filters.sort, page: filters.page, pageSize: filters.pageSize }),
    ]);
    Object.assign(overview, ov);
    items.value = list.items;
    total.value = list.total;
    scannedOnce.value = Boolean(ov.lastScannedAt);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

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
.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 14px 16px;
}
.missing-list {
  display: flex;
  flex-direction: column;
}
.missing-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 0;
  border-bottom: 1px solid var(--ph-border);
}
.missing-row:last-child {
  border-bottom: none;
}
.missing-poster {
  width: 46px;
  height: 66px;
  border-radius: 7px;
  overflow: hidden;
  background: var(--ph-panel-3);
  flex: none;
  display: grid;
  place-items: center;
  font-size: 13px;
  font-weight: 600;
  color: var(--ph-text-2);
  cursor: pointer;
}
.missing-poster img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.missing-main {
  flex: 1;
  min-width: 0;
}
.missing-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  flex-wrap: wrap;
}
.missing-title:hover {
  color: var(--ph-accent);
}
.missing-sub {
  font-size: 12px;
  color: var(--ph-text-3);
  margin-top: 4px;
}
.missing-sub .danger {
  color: var(--ph-danger);
}
.missing-progress {
  margin-top: 8px;
  max-width: 320px;
}
.missing-actions {
  display: flex;
  gap: 8px;
  flex: none;
}
.pager {
  display: flex;
  justify-content: flex-end;
  padding: 12px 16px;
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
@media (max-width: 900px) {
  .missing-actions {
    flex-direction: column;
  }
  .missing-progress {
    max-width: 100%;
  }
}
</style>
