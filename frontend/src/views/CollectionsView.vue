<template>
  <div>
    <PageHeader v-if="!embedded" title="电影合集" description="按 TMDB 合集归类，一眼看出哪些系列还没收全。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
        <el-button :loading="syncing" @click="syncFromLibrary">
          <el-icon><MagicStick /></el-icon>
          <span>从本地电影补齐</span>
        </el-button>
        <el-button type="primary" :loading="refreshing" @click="refreshAll">
          <el-icon><Download /></el-icon>
          <span>拉取合集成员</span>
        </el-button>
      </template>
    </PageHeader>

    <!-- 存量合集未出现的原因说明 + 一键补齐（仅独立页显示） -->
    <div v-if="!embedded" class="hint-bar">
      <el-icon><InfoFilled /></el-icon>
      <div class="hint-text">
        <b>合集没显示？</b> 合集归属来自 TMDB 元数据扫描，而扫描默认跳过近期已同步的电影——升级前就同步完的存量电影不会被回填。
        点「从本地电影补齐」会逐部检查它们的 TMDB 合集归属并拉取成员；之后再「拉取合集成员」保持最新。
      </div>
    </div>

    <div v-if="!embedded" class="stat-row">
      <StatCard label="合集数" :value="stats.collections" :icon="Grid" />
      <StatCard label="合集内影片" :value="stats.members" :icon="Film" />
      <StatCard label="已入库" :value="stats.owned" :icon="CircleCheck" tone="success" />
      <StatCard label="缺失影片" :value="stats.missing" :icon="WarningFilled" :tone="stats.missing ? 'danger' : 'muted'" />
    </div>

    <!-- 嵌入影视库 tab 时搜索由上层筛选条统一提供，这里不再重复 -->
    <div v-if="!embedded" class="ph-card pad" style="margin-bottom: 16px">
      <div class="ph-row wrap" style="gap: 10px">
        <el-input
          v-model="query.q"
          placeholder="搜索合集名称"
          clearable
          style="max-width: 260px"
          @keyup.enter="load"
          @clear="load"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-checkbox v-if="!embedded" v-model="query.onlyMissing" @change="load">只看有缺失的合集</el-checkbox>
        <span class="ph-muted" style="font-size: 14px">共 {{ total }} 个合集</span>
      </div>
    </div>

    <!-- 内嵌影视库 tab 时，与电影/电视剧 tab 一致显示条目数 -->
    <div v-if="embedded" class="ph-row" style="margin: 14px 0 12px">
      <span class="ph-muted" style="font-size: 14.5px">共 {{ total }} 条</span>
    </div>

    <div v-if="loading" class="collection-grid">
      <div v-for="n in 8" :key="n" class="ph-card" style="overflow: hidden">
        <el-skeleton animated>
          <template #template>
            <el-skeleton-item variant="image" style="width: 100%; aspect-ratio: 2 / 3" />
            <div style="padding: 10px">
              <el-skeleton-item variant="text" style="width: 70%" />
              <el-skeleton-item variant="text" style="width: 40%; margin-top: 6px" />
            </div>
          </template>
        </el-skeleton>
      </div>
    </div>

    <div v-else-if="items.length" class="collection-grid">
      <div
        v-for="item in items"
        :key="item.id"
        class="collection-card"
        @click="openCollectionDetail(item.id)"
      >
        <div class="collection-cover">
          <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.name" loading="lazy" @error="$event.target.style.display = 'none'" />
          <div class="collection-cover-fallback">{{ item.name.slice(0, 2) }}</div>
          <span v-if="item.missingCount" class="collection-badge">缺 {{ item.missingCount }} 部</span>
          <span v-else-if="item.ownedCount" class="collection-badge done">已收全</span>
          <div class="collection-caption">
            <div class="collection-name" :title="item.name">{{ item.name }}</div>
            <div class="collection-sub">
              <span>{{ item.ownedCount ?? 0 }} / {{ item.itemCount || item.ownedCount + item.missingCount }} 部已入库</span>
            </div>
          </div>
        </div>
        <div v-if="!embedded" class="collection-meta">
          <div class="collection-bar">
            <div class="collection-bar-fill" :style="{ width: `${progressOf(item)}%` }" />
          </div>
        </div>
      </div>
    </div>

    <EmptyState
      v-else
      title="还没有合集数据"
      description="合集来自 TMDB 的电影系列信息。点「从本地电影补齐」扫描已入库电影的合集归属，或「拉取合集成员」刷新已有合集。"
    />

    <div v-if="items.length" class="ph-row" style="justify-content: center; margin-top: 20px">
      <span v-if="loadingMore" class="ph-muted">加载中…</span>
      <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
      <span v-else class="ph-muted">已加载全部 {{ total }} 个合集</span>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  CircleCheck, Download, Film, Grid, InfoFilled, MagicStick, Refresh, Search, WarningFilled,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';
import { openInNewTab } from '../utils/discoverOpen.js';

const props = defineProps({
  /** 作为影视库 tab 内嵌时隐藏页面标题，搜索由上层筛选条提供 */
  embedded: { type: Boolean, default: false },
  /** 上层影视库筛选条传入的关键词（内嵌时生效） */
  q: { type: String, default: '' },
});

const router = useRouter();

function openCollectionDetail(id) {
  if (id) openInNewTab(router, `/collections/${id}`);
}

const loading = ref(true);
const loadingMore = ref(false);
const refreshing = ref(false);
const syncing = ref(false);
const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const stats = ref({ collections: 0, members: 0, owned: 0, missing: 0 });
const query = reactive({ q: '', page: 1, pageSize: 24, onlyMissing: false });

function progressOf(item) {
  const count = item.itemCount || (item.ownedCount || 0) + (item.missingCount || 0);
  if (!count) return 0;
  return Math.round(((item.ownedCount || 0) / count) * 100);
}

async function load({ append = false } = {}) {
  if (append) loadingMore.value = true;
  else loading.value = true;
  try {
    const [list, stat] = await Promise.all([
      api.movieCollections.list({
        ...query,
        q: props.embedded ? props.q : query.q,
        onlyMissing: query.onlyMissing ? 'true' : undefined,
      }),
      append ? Promise.resolve(stats.value) : api.movieCollections.stats(),
    ]);
    if (append) {
      const seen = new Set(items.value.map((item) => item.id));
      for (const item of list.items) if (!seen.has(item.id)) items.value.push(item);
    } else {
      items.value = list.items;
    }
    total.value = list.total;
    totalPages.value = list.totalPages;
    if (!append) stats.value = stat;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

const hasMore = computed(() => query.page < totalPages.value);

function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  query.page += 1;
  load({ append: true });
}

useInfiniteScroll({
  loading: computed(() => loading.value || loadingMore.value),
  hasMore,
  onLoadMore: loadMore,
});

async function refreshAll() {
  refreshing.value = true;
  try {
    const result = await api.movieCollections.refreshAll();
    ElMessage.success(result.deduplicated ? '已有合集刷新任务在排队' : '已排队拉取合集成员，完成后自动刷新');
    setTimeout(() => {
      query.page = 1;
      load();
    }, 3000);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    refreshing.value = false;
  }
}

async function syncFromLibrary() {
  syncing.value = true;
  try {
    const result = await api.movieCollections.syncFromLibrary();
    ElMessage.success(
      result.deduplicated
        ? '已有补齐任务在排队，可在任务中心查看进度'
        : '已开始扫描本地电影并补齐合集归属，可在任务中心查看进度',
    );
    setTimeout(() => {
      query.page = 1;
      load();
    }, 4000);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    syncing.value = false;
  }
}

watch(() => props.q, () => {
  if (props.embedded) {
    query.page = 1;
    load();
  }
});

onMounted(load);
</script>

<style scoped>
.hint-bar {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  padding: 10px 13px;
  margin-bottom: 14px;
  border: 1px dashed var(--ph-accent);
  border-radius: 9px;
  background: var(--ph-accent-soft);
  color: var(--ph-text-2);
  font-size: 14px;
  line-height: 1.7;
}
.hint-bar .el-icon {
  color: var(--ph-accent);
  margin-top: 2px;
  flex: none;
}
.hint-text b {
  color: var(--ph-text);
}
.stat-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
/* 与影视库海报墙同一尺寸：桌面一行 6 个 */
.collection-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 1100px) { .collection-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 900px) { .collection-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .collection-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 560px) { .collection-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.collection-card {
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--ph-panel);
  cursor: pointer;
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.collection-card:hover {
  transform: translateY(-2px);
  border-color: var(--ph-accent);
}
.collection-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  background: var(--ph-panel-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.collection-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  position: absolute;
  inset: 0;
}
.collection-cover-fallback {
  font-size: 24px;
  font-weight: 700;
  color: var(--ph-text-3);
  letter-spacing: 2px;
}
.collection-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  background: var(--ph-danger);
  color: #fff;
  font-size: 14px;
  border-radius: 6px;
  padding: 2px 7px;
}
.collection-badge.done {
  background: var(--ph-success, #2e7d32);
}
.collection-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 32px 12px 10px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.86));
}
.collection-meta {
  padding: 10px 12px 12px;
}
.collection-name {
  font-size: 15.5px;
  font-weight: 600;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.collection-sub {
  font-size: 14.5px;
  color: rgba(255, 255, 255, 0.82);
  margin-top: 3px;
}
.collection-bar {
  height: 4px;
  border-radius: 2px;
  background: var(--ph-border);
  overflow: hidden;
}
.collection-bar-fill {
  height: 100%;
  background: var(--ph-accent);
  border-radius: 2px;
}
</style>
