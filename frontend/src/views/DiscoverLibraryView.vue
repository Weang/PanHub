<template>
  <div class="online-page">
    <PageHeader title="在线影视" description="通过 TMDB 浏览热门与高分影视，点击即可查看详情并添加入库。" />

    <div class="online-toolbar">
      <el-input
        v-model="keyword"
        placeholder="搜索电影、剧集或合集"
        size="large"
        clearable
        @keyup.enter="runSearch"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
      <el-button type="primary" size="large" :loading="searching" @click="runSearch">搜索</el-button>
      <el-button v-if="searchMode" size="large" @click="exitSearch">返回推荐</el-button>
    </div>

    <!-- 搜索结果 -->
    <template v-if="searchMode">
      <div class="result-head">
        <h2 class="result-title">
          搜索结果<span class="result-count">· {{ filteredItems.length }} 条</span>
        </h2>
        <div class="search-tabs">
          <button
            v-for="tab in searchTabs"
            :key="tab.value"
            type="button"
            class="tab-chip"
            :class="{ 'is-active': searchType === tab.value }"
            @click="searchType = tab.value"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div v-if="searching" class="poster-grid">
        <div v-for="n in 18" :key="n" class="skeleton-card">
          <el-skeleton animated>
            <template #template><el-skeleton-item class="skeleton-cover" /></template>
          </el-skeleton>
        </div>
      </div>
      <div v-else-if="filteredItems.length" class="poster-grid">
        <div v-for="item in filteredItems" :key="feedItemKey(item)" class="feed-card" @click="openItem(item)">
          <FeedPoster :item="item" />
        </div>
      </div>
      <EmptyState v-else :icon="Film" title="没有匹配的影视" description="换个关键词试试。" />
    </template>

    <!-- 分类海报墙 -->
    <template v-else>
      <div class="category-bar">
        <div class="category-tabs">
          <button
            v-for="cat in CATEGORIES"
            :key="cat.key"
            type="button"
            class="tab-chip"
            :class="{ 'is-active': activeKey === cat.key }"
            @click="selectCategory(cat)"
          >
            {{ cat.label }}
          </button>
        </div>
        <button type="button" class="filter-link" @click="openList">
          更多筛选 <el-icon><ArrowRight /></el-icon>
        </button>
      </div>

      <div v-if="errorMessage" class="ph-card pad error-block">
        <el-icon><Warning /></el-icon>
        <div>
          <b>{{ errorMessage }}</b>
          <p>请检查「系统设置 → 元数据（TMDB）」中的 API Key 配置。</p>
        </div>
      </div>

      <div v-if="loading" class="poster-grid">
        <div v-for="n in 18" :key="n" class="skeleton-card">
          <el-skeleton animated>
            <template #template><el-skeleton-item class="skeleton-cover" /></template>
          </el-skeleton>
        </div>
      </div>
      <div v-else-if="items.length" class="poster-grid">
        <div v-for="item in items" :key="feedItemKey(item)" class="feed-card" @click="openItem(item)">
          <FeedPoster :item="item" />
        </div>
      </div>
      <EmptyState
        v-else-if="!errorMessage"
        :icon="Film"
        title="暂无数据"
        description="当前分类暂时没有可展示的影视。"
      />

      <div v-if="!loading && (items.length || hasMore)" class="load-more">
        <el-button v-if="hasMore" :loading="loadingMore" @click="loadMore">加载更多</el-button>
        <span v-else-if="items.length" class="ph-muted">已加载全部</span>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { ArrowRight, Film, Search, Warning } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import FeedPoster from '../components/FeedPoster.vue';
import { api } from '../api/index.js';
import { feedItemKey, openDiscoverItem, openInNewTab } from '../utils/discoverOpen.js';

const router = useRouter();
const route = useRoute();

const CATEGORIES = [
  { key: 'trending-tv', label: '热门剧集', title: '热门剧集', type: 'tv', sort: 'trending' },
  { key: 'trending-movie', label: '热门电影', title: '热门电影', type: 'movie', sort: 'trending' },
  { key: 'top-tv', label: '高分剧集', title: '高分剧集', type: 'tv', sort: 'vote_average.desc' },
  { key: 'top-movie', label: '高分电影', title: '高分电影', type: 'movie', sort: 'vote_average.desc' },
  { key: 'anime', label: '热门动漫', title: '热门动漫', type: 'tv', sort: 'popularity.desc', genre: '16' },
];

const activeKey = ref(CATEGORIES[0].key);
const activeCategory = computed(() => CATEGORIES.find((cat) => cat.key === activeKey.value) || CATEGORIES[0]);

const items = ref([]);
const page = ref(1);
const totalPages = ref(1);
const loading = ref(false);
const loadingMore = ref(false);
const errorMessage = ref('');
let feedSeq = 0;

const keyword = ref('');
const searching = ref(false);
const searchMode = ref(false);
const searchItems = ref([]);
const searchType = ref('all');
const opening = ref(false);
const searchTabs = [
  { value: 'all', label: '全部' },
  { value: 'movie', label: '电影' },
  { value: 'series', label: '电视剧' },
  { value: 'collection', label: '合集' },
];
const filteredItems = computed(() =>
  searchType.value === 'all'
    ? searchItems.value
    : searchItems.value.filter((item) => item.type === searchType.value),
);
const hasMore = computed(() => page.value < totalPages.value);

function feedParams(cat, targetPage = 1) {
  const params = { type: cat.type, page: targetPage, pageSize: 24 };
  if (cat.sort) params.sort = cat.sort;
  if (cat.genre) params.genre = cat.genre;
  return params;
}

async function loadCategory({ append = false } = {}) {
  const cat = activeCategory.value;
  const targetPage = append ? page.value + 1 : 1;
  const seq = ++feedSeq;
  if (append) loadingMore.value = true;
  else loading.value = true;
  errorMessage.value = '';
  try {
    const result = await api.discover.feed(feedParams(cat, targetPage));
    if (seq !== feedSeq) return;
    const nextItems = result.items || [];
    if (append) {
      const seen = new Set(items.value.map(feedItemKey));
      for (const item of nextItems) {
        const key = feedItemKey(item);
        if (!seen.has(key)) {
          items.value.push(item);
          seen.add(key);
        }
      }
    } else {
      items.value = nextItems;
    }
    page.value = targetPage;
    totalPages.value = result.totalPages || 1;
  } catch (error) {
    if (seq !== feedSeq) return;
    errorMessage.value = error.message;
    if (!append) {
      items.value = [];
      page.value = 1;
      totalPages.value = 1;
    }
  } finally {
    if (seq === feedSeq) {
      loading.value = false;
      loadingMore.value = false;
    }
  }
}

function selectCategory(cat) {
  if (activeKey.value === cat.key && !errorMessage.value) return;
  activeKey.value = cat.key;
  items.value = [];
  page.value = 1;
  totalPages.value = 1;
  loadCategory();
}

function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  loadCategory({ append: true });
}

function openList() {
  const cat = activeCategory.value;
  const query = {
    title: cat.title,
    type: cat.type,
    sort: cat.sort || 'trending',
    fixedType: '1',
  };
  if (cat.genre) query.genre = cat.genre;
  router.push({ path: '/online/list', query });
}

async function runSearch() {
  const q = keyword.value.trim();
  if (!q) {
    ElMessage.warning('请输入搜索关键词');
    return;
  }
  searching.value = true;
  searchMode.value = true;
  errorMessage.value = '';
  try {
    const result = await api.discover.search({ q });
    searchItems.value = result.items || [];
    if (!searchItems.value.length) ElMessage.info('没有找到匹配的影视');
  } catch (error) {
    errorMessage.value = error.message;
    searchItems.value = [];
  } finally {
    searching.value = false;
  }
}

function exitSearch() {
  searchMode.value = false;
  keyword.value = '';
  searchItems.value = [];
}

async function openItem(item) {
  if (item?.type === 'collection' && item.tmdbId) {
    try {
      const result = await api.movieCollections.resolve(item.tmdbId);
      openInNewTab(router, { name: 'collection-detail', params: { id: result.collection.id } });
    } catch (error) {
      ElMessage.error(error.message);
    }
    return;
  }
  openDiscoverItem(item, router, opening);
}

onMounted(async () => {
  const initial = String(route.query.q || '').trim();
  if (initial) {
    keyword.value = initial;
    await runSearch();
    return;
  }
  await loadCategory();
});
</script>

<style scoped>
.online-toolbar {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 18px;
}
.online-toolbar :deep(.el-input) {
  flex: 1;
  width: auto;
}

.category-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.category-tabs,
.search-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.tab-chip {
  border: 1px solid var(--ph-border);
  background: transparent;
  color: var(--ph-text-2);
  font-size: 14.5px;
  padding: 6px 16px;
  border-radius: 18px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.tab-chip:hover {
  border-color: var(--ph-accent);
  color: var(--ph-accent);
}
.tab-chip.is-active {
  background: var(--ph-accent);
  border-color: var(--ph-accent);
  color: #fff;
}
.filter-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  border: none;
  background: none;
  color: var(--ph-text-3);
  font-size: 14.5px;
  cursor: pointer;
  padding: 4px 2px;
}
.filter-link:hover {
  color: var(--ph-accent);
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.result-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}
.result-count {
  margin-left: 6px;
  font-size: 14.5px;
  font-weight: 400;
  color: var(--ph-text-3);
}

.skeleton-card {
  border-radius: 8px;
  overflow: hidden;
}
.skeleton-cover {
  height: auto !important;
  width: 100%;
  aspect-ratio: 2 / 3;
  border-radius: 8px;
  display: block;
}

.error-block {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  color: var(--ph-warn);
  font-size: 14.5px;
  margin-bottom: 18px;
}
.error-block p {
  margin: 4px 0 0;
}

.load-more {
  display: flex;
  justify-content: center;
  padding: 20px 0 8px;
  font-size: 14.5px;
}
</style>
