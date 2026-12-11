<template>
  <div>
    <PageHeader :title="pageTitle" :description="pageDesc">
      <template #actions>
        <el-button :loading="loading" @click="fetchData">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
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
      <template v-if="currentType !== 'collection'">
        <div class="ph-spacer" />
        <el-input
          v-model="filters.q"
          placeholder="搜索片名或 TMDB ID"
          clearable
          style="width: 220px"
          @input="onSearchInput"
          @clear="onSearchInput"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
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
          <el-option label="年份排序" value="year" />
          <el-option label="评分排序" value="rating" />
        </el-select>
      </template>
    </div>

    <!-- 电影合集 tab：内嵌合集面板（与独立页共用同一份逻辑） -->
    <CollectionsView v-if="currentType === 'collection'" embedded />

    <template v-else>
      <div v-if="libraryChip" class="ph-row" style="margin-top: 10px; gap: 8px">
        <span class="ph-chip accent">
          仅显示媒体库：{{ libraryChip }}
          <el-icon style="cursor: pointer" @click="clearLibrary"><Close /></el-icon>
        </span>
      </div>

      <div class="ph-row" style="margin: 14px 0 12px">
        <span class="ph-muted" style="font-size: 12.5px">
          共 {{ total }} 条 · 第 {{ filters.page }} / {{ totalPages }} 页
        </span>
        <div class="ph-spacer" />
        <span v-if="loading" class="ph-muted" style="font-size: 12px">加载中…</span>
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

      <div v-if="total > 0" class="pager" :style="isMobile ? 'justify-content:center' : ''">
        <el-pagination
          v-model:current-page="filters.page"
          :page-size="filters.pageSize"
          :total="total"
          :page-sizes="[24, 48, 96, 120]"
          :layout="isMobile ? 'prev, pager, next' : 'sizes, prev, pager, next, jumper'"
          :small="isMobile"
          background
          @current-change="applyFilter"
          @size-change="onSizeChange"
        />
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
import { useIsMobile } from '../composables/useViewport.js';

const isMobile = useIsMobile();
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
  page: 1,
  pageSize: 48,
  libraryId: '',
  type: '',
});

const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const loading = ref(true);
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
  filters.page = Number(query.page) > 0 ? Number(query.page) : 1;
  filters.pageSize = [24, 48, 96, 120].includes(Number(query.pageSize)) ? Number(query.pageSize) : 48;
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
  if (filters.page > 1) query.page = String(filters.page);
  if (filters.pageSize !== 48) query.pageSize = String(filters.pageSize);
  router.replace({ path: '/media', query });
}

async function fetchData() {
  // 合集 tab 由内嵌面板自己取数，跳过媒体列表请求
  if (filters.type === 'collection') {
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const params = {
      page: filters.page,
      pageSize: filters.pageSize,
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
      api.media.years(filters.type || undefined).catch(() => []),
    ]);
    items.value = result.items;
    total.value = result.total;
    totalPages.value = result.totalPages;
    years.value = yearList;
    if (filters.libraryId) {
      const library = await api.collections.detail(filters.libraryId).catch(() => null);
      libraryChip.value = library ? `${library.serverName} · ${library.name}` : `#${filters.libraryId}`;
    } else {
      libraryChip.value = '';
    }
  } catch (error) {
    ElMessage.error(error.message);
    items.value = [];
    total.value = 0;
  } finally {
    loading.value = false;
  }
}

let searchTimer = null;
function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filters.page = 1;
    applyFilter();
  }, 320);
}

function applyFilter() {
  filters.page = Number(filters.page) || 1;
  pushQuery();
  fetchData();
}

function onSizeChange(size) {
  filters.pageSize = size;
  filters.page = 1;
  applyFilter();
}

function switchType(type) {
  filters.type = type;
  filters.page = 1;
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
  filters.page = 1;
  applyFilter();
}

function clearLibrary() {
  filters.libraryId = '';
  filters.page = 1;
  applyFilter();
}

function openDetail(item) {
  router.push(`/media/${item.id}`);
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
  font-size: 12.5px;
  font-weight: 500;
  padding: 6px 14px;
  border-radius: 7px;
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
.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 22px;
}
</style>
