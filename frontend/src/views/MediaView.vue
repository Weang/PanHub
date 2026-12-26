<template>
  <div>
    <PageHeader :title="pageTitle" :description="pageDesc">
      <template #actions>
        <el-button :loading="syncingAll" :disabled="syncingAll" @click="syncAllServers">
          <el-icon v-if="!syncingAll"><Refresh /></el-icon>
          <span>同步媒体服务器</span>
        </el-button>
        <el-button @click="$router.push('/libraries')">
          <el-icon><Monitor /></el-icon>
          <span>媒体服务器</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad filter-bar">
      <div class="type-tabs">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          class="type-tab"
          :class="{ 'is-active': currentType === tab.key }"
          @click="switchType(tab.key)"
        >
          {{ tab.label }}
        </button>
      </div>
      <div class="ph-spacer" />
      <el-input
        v-model="filters.q"
        :placeholder="currentType === 'collection' ? '搜索合集名称' : '搜索片名或 TMDB ID'"
        clearable
        style="width: 220px"
        @input="onSearchInput"
        @clear="onSearchInput"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
      <template v-if="currentType !== 'collection'">
        <el-select v-model="filters.year" placeholder="年份" clearable style="width: 110px" @change="applyFilter">
          <el-option v-for="year in years" :key="year" :label="String(year)" :value="String(year)" />
        </el-select>
        <el-select v-model="filters.serverId" placeholder="服务器" clearable style="width: 150px" @change="applyFilter">
          <el-option v-for="server in servers" :key="server.id" :label="server.name" :value="String(server.id)" />
        </el-select>
        <el-select v-if="filters.type !== 'movie'" v-model="filters.completeness" placeholder="完整度" clearable style="width: 130px" @change="applyFilter">
          <el-option label="有缺失" value="missing" />
          <el-option label="已完整" value="complete" />
          <el-option label="未匹配 TMDB" value="unmatched" />
        </el-select>
        <el-select v-model="filters.sort" style="width: 130px" @change="applyFilter">
          <el-option label="最近入库" value="added" />
          <el-option label="标题排序" value="title" />
          <el-option label="发行时间排序" value="year" />
          <el-option label="评分排序" value="rating" />
        </el-select>
      </template>
    </div>

    <!-- 电影合集 tab：内嵌合集面板（与独立页共用同一份逻辑） -->
    <CollectionsView v-if="currentType === 'collection'" embedded :q="filters.q" />

    <template v-else>
      <div v-if="libraryChip" class="ph-row" style="margin-top: 10px; gap: 8px">
        <span class="ph-chip accent">
          仅显示媒体库：{{ libraryChip }}
          <el-icon style="cursor: pointer" @click="clearLibrary"><Close /></el-icon>
        </span>
      </div>

      <div class="ph-row" style="margin: 14px 0 12px">
        <span class="ph-muted" style="font-size: 14.5px">共 {{ total }} 条</span>
        <div class="ph-spacer" />
        <span v-if="loading" class="ph-muted" style="font-size: 14px">加载中…</span>
      </div>

      <PosterGrid :items="items" :loading="loading" @select="openDetail">
        <template #empty>
          <div class="ph-card">
            <EmptyState
              :title="hasFilters ? '没有匹配的影视' : '还没有影视数据'"
              :description="hasFilters ? '换一个关键词或清除筛选条件试试。' : '先添加媒体服务器并同步，媒体库内容会出现在这里。'"
              :icon="Film"
            >
              <template #actions>
                <el-button v-if="hasFilters" @click="resetFilters">清除筛选</el-button>
                <el-button v-else type="primary" @click="$router.push('/libraries')">去添加媒体服务器</el-button>
              </template>
            </EmptyState>
          </div>
        </template>
      </PosterGrid>

      <div v-if="total > 0" class="load-more">
        <span v-if="loadingMore" class="ph-muted">加载中…</span>
        <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
        <span v-else class="ph-muted">已加载全部 {{ total }} 条</span>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Close, Film, Monitor, Refresh, Search } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import PosterGrid from '../components/PosterGrid.vue';
import EmptyState from '../components/EmptyState.vue';
import CollectionsView from './CollectionsView.vue';
import { api } from '../api/index.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';
import { openInNewTab } from '../utils/discoverOpen.js';
import { advancePending, taskIdsFromSyncResult } from '../utils/autoSync.js';

const route = useRoute();
const router = useRouter();

const tabs = [
  { key: '', label: '全部' },
  { key: 'movie', label: '电影' },
  { key: 'series', label: '电视剧' },
  { key: 'collection', label: '电影合集' },
];

const filters = reactive({
  q: '',
  year: '',
  serverId: '',
  sort: 'added',
  completeness: '',
  libraryId: '',
  type: '',
});

const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const loading = ref(true);
const loadingMore = ref(false);
const page = ref(1);
const pageSize = ref(48);
const years = ref([]);
const servers = ref([]);
const libraryChip = ref('');

const currentType = computed(() => filters.type);

const pageTitle = computed(() => {
  if (filters.type === 'movie') return '电影';
  if (filters.type === 'series') return '电视剧';
  if (filters.type === 'collection') return '电影合集';
  return '影视库';
});

const pageDesc = computed(() => {
  if (filters.type === 'collection') return '按 TMDB 合集归类，看看哪些系列还没收全。';
  if (filters.libraryId) return '按媒体库筛选的影视内容，数据来自媒体服务器同步结果。';
  return '电影与电视剧统一管理，元数据在多个服务器间共享，入库情况按服务器独立统计。';
});

const hasFilters = computed(() =>
  Boolean(filters.q || filters.year || filters.serverId || filters.libraryId || filters.completeness),
);

function readQuery() {
  const query = route.query;
  filters.type = ['movie', 'series', 'collection'].includes(query.type) ? query.type : '';
  filters.q = query.q ? String(query.q) : '';
  filters.year = query.year ? String(query.year) : '';
  filters.serverId = query.serverId ? String(query.serverId) : '';
  filters.libraryId = query.libraryId ? String(query.libraryId) : '';
  filters.sort = query.sort ? String(query.sort) : 'added';
  filters.completeness = query.completeness ? String(query.completeness) : '';
}

function pushQuery() {
  const query = {};
  if (filters.type) query.type = filters.type;
  if (filters.q) query.q = filters.q;
  if (filters.year) query.year = filters.year;
  if (filters.serverId) query.serverId = filters.serverId;
  if (filters.libraryId) query.libraryId = filters.libraryId;
  if (filters.sort && filters.sort !== 'added') query.sort = filters.sort;
  if (filters.completeness) query.completeness = filters.completeness;
  router.replace({ path: '/media', query });
}

async function fetchData({ append = false } = {}) {
  // 合集 tab 由内嵌面板自己取数，跳过媒体列表请求
  if (filters.type === 'collection') {
    loading.value = false;
    return;
  }
  if (append) loadingMore.value = true;
  else loading.value = true;
  try {
    const params = {
      page: page.value,
      pageSize: pageSize.value,
      sort: filters.sort,
    };
    if (filters.type) params.type = filters.type;
    if (filters.q) params.q = filters.q;
    if (filters.year) params.year = filters.year;
    if (filters.serverId) params.serverId = filters.serverId;
    if (filters.libraryId) params.libraryId = filters.libraryId;
    if (filters.completeness) params.completeness = filters.completeness;

    const [result, yearList] = await Promise.all([
      api.media.list(params),
      append ? Promise.resolve(years.value) : api.media.years(filters.type || undefined).catch(() => []),
    ]);
    if (append) {
      const seen = new Set(items.value.map((item) => item.id));
      for (const item of result.items) if (!seen.has(item.id)) items.value.push(item);
    } else {
      items.value = result.items;
    }
    total.value = result.total;
    totalPages.value = result.totalPages;
    if (!append) years.value = yearList;
    if (filters.libraryId) {
      const library = await api.collections.detail(filters.libraryId).catch(() => null);
      libraryChip.value = library ? `${library.serverName} · ${library.name}` : `#${filters.libraryId}`;
    } else if (!append) {
      libraryChip.value = '';
    }
  } catch (error) {
    if (!append) {
      ElMessage.error(error.message);
      items.value = [];
      total.value = 0;
    } else {
      ElMessage.error(error.message);
    }
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

const syncingAll = ref(false);

/** 右上角手动同步：同步所有启用中的媒体服务器，等全部任务结束后刷新列表 */
async function syncAllServers() {
  if (syncingAll.value) return;
  syncingAll.value = true;
  try {
    const result = await api.servers.syncAll();
    const ids = taskIdsFromSyncResult(result);
    // 兼容拦截器解包后的形状
    const serverCount = result?.serverCount ?? result?.data?.serverCount ?? ids.length;
    if (!ids.length) {
      ElMessage.info('没有可同步的媒体服务器');
      return;
    }
    ElMessage.success(`已开始同步 ${serverCount} 个媒体服务器`);
    let pending = new Set(ids);
    for (let tick = 0; tick < 900 && pending.size; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const idList = [...pending];
      const details = await Promise.all(idList.map((id) => api.tasks.detail(id).catch(() => null)));
      const map = new Map();
      idList.forEach((id, index) => {
        const task = details[index]?.task || details[index]?.data?.task;
        if (task) map.set(id, task);
      });
      pending = advancePending(pending, map);
    }
    await fetchData();
    ElMessage.success('媒体服务器同步完成');
  } catch (error) {
    ElMessage.error(error?.message || '同步媒体服务器失败');
  } finally {
    syncingAll.value = false;
  }
}

const hasMore = computed(() => page.value < totalPages.value);

function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  page.value += 1;
  fetchData({ append: true });
}

useInfiniteScroll({
  loading: computed(() => loading.value || loadingMore.value),
  hasMore,
  onLoadMore: loadMore,
});

let searchTimer = null;
function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    page.value = 1;
    applyFilter();
  }, 320);
}

function applyFilter() {
  page.value = 1;
  pushQuery();
  fetchData();
}

function switchType(type) {
  filters.type = type;
  page.value = 1;
  filters.year = '';
  if (type === 'movie' || type === 'collection') filters.completeness = '';
  applyFilter();
}

function resetFilters() {
  filters.q = '';
  filters.year = '';
  filters.serverId = '';
  filters.libraryId = '';
  filters.completeness = '';
  filters.sort = 'added';
  page.value = 1;
  applyFilter();
}

function clearLibrary() {
  filters.libraryId = '';
  page.value = 1;
  applyFilter();
}

function openDetail(item) {
  // 虚拟待同步条目（id 为 ingest-<runId>）没有 media_item，详情走 TMDB 路由
  if (String(item.id).startsWith('ingest-') && item.tmdbId) {
    openInNewTab(router, `/media/tmdb/${item.type === 'series' ? 'series' : 'movie'}/${item.tmdbId}`);
    return;
  }
  openInNewTab(router, `/media/${item.id}`);
}

watch(
  () => route.query,
  () => {
    readQuery();
    fetchData();
  },
);

onMounted(async () => {
  readQuery();
  try {
    servers.value = await api.servers.list();
  } catch {
    servers.value = [];
  }
  fetchData();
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
.load-more {
  display: flex;
  justify-content: center;
  margin-top: 18px;
  font-size: 14.5px;
}
</style>
