<template>
  <div class="online-page">
    <!-- 顶部固定搜索框 -->
    <div class="online-search-sticky">
      <div class="online-search-inner">
        <el-input
          v-model="keyword"
          placeholder="搜索影视名称"
          size="large"
          clearable
          @keyup.enter="runSearch"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" size="large" :loading="searching" @click="runSearch">搜索</el-button>
        <el-button v-if="searchMode" size="large" @click="exitSearch">退出搜索</el-button>
        <el-button size="large" :loading="loading" @click="reload">
          <el-icon><Refresh /></el-icon>
        </el-button>
      </div>
    </div>

    <div class="online-content">
      <!-- 搜索结果 -->
      <template v-if="searchMode">
        <div class="section-head">
          <h2 class="section-title">搜索结果<span class="section-count">· {{ filteredItems.length }} 条</span></h2>
        </div>
        <div class="search-tabs">
          <button v-for="tab in searchTabs" :key="tab.value" type="button" class="search-tab"
            :class="{ 'is-active': searchType === tab.value }" @click="searchType = tab.value">
            {{ tab.label }}
          </button>
        </div>
        <div v-if="searching" class="poster-grid">
          <div v-for="n in 12" :key="n" class="ph-card" style="overflow: hidden">
            <el-skeleton animated>
              <template #template>
                <el-skeleton-item variant="image" style="width: 100%; aspect-ratio: 2 / 3" />
                <div style="padding: 10px">
                  <el-skeleton-item variant="text" style="width: 80%" />
                  <el-skeleton-item variant="text" style="width: 45%; margin-top: 6px" />
                </div>
              </template>
            </el-skeleton>
          </div>
        </div>
        <div v-else-if="filteredItems.length" class="poster-grid">
          <div v-for="item in filteredItems" :key="feedItemKey(item)" class="feed-card" @click="openItem(item)">
            <FeedPoster :item="item" />
          </div>
        </div>
        <EmptyState
          v-else
          :icon="Film"
          title="没有匹配的影视"
          description="换个关键词试试。"
        />
      </template>

      <!-- 分区海报墙 -->
      <template v-else>
        <div v-if="errorMessage" class="ph-card pad error-block">
          <el-icon><Warning /></el-icon>
          <div>
            <b>{{ errorMessage }}</b>
            <p>豆瓣接口为非官方 JSON 接口，可能限流；TMDB 需配置 API Key。可点刷新重试。</p>
          </div>
        </div>

        <section v-for="section in sections" :key="section.key" class="rail-section">
          <div class="section-head">
            <h2 class="section-title">
              <span class="section-bar" :class="section.source" />
              {{ section.title }}
            </h2>
            <button type="button" class="more-link" @click="openList(section)">
              更多 <el-icon><ArrowRight /></el-icon>
            </button>
          </div>
          <div v-if="loading" class="rail">
            <div v-for="n in 12" :key="n" class="rail-card ph-card">
              <el-skeleton animated>
                <template #template>
                  <el-skeleton-item variant="image" style="width: 100%; aspect-ratio: 2 / 3" />
                </template>
              </el-skeleton>
            </div>
          </div>
          <div v-else-if="section.items?.length" class="rail">
            <div
              v-for="item in section.items"
              :key="feedItemKey(item)"
              class="rail-card"
              @click="openItem(item)"
            >
              <FeedPoster :item="item" />
            </div>
          </div>
          <div v-else class="rail-empty ph-muted">暂无数据</div>
        </section>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { ArrowRight, Film, Refresh, Search, Warning } from '@element-plus/icons-vue';
import EmptyState from '../components/EmptyState.vue';
import FeedPoster from '../components/FeedPoster.vue';
import { api } from '../api/index.js';
import { feedItemKey, openDiscoverItem } from '../utils/discoverOpen.js';

const router = useRouter();
const route = useRoute();

// 分区定义：每个分区对应一组 feed 查询参数，更多页用同样参数打开列表页
const SECTION_DEFS = [
  { key: 'tmdb-tv', title: 'TMDB热门电视剧', source: 'tmdb', type: 'tv', sort: 'trending' },
  { key: 'tmdb-movie', title: 'TMDB热门电影', source: 'tmdb', type: 'movie', sort: 'trending' },
  { key: 'douban-movie', title: '豆瓣热门电影', source: 'douban', type: 'movie', tag: '热门' },
  { key: 'douban-tv', title: '豆瓣热门电视剧', source: 'douban', type: 'tv', tag: '热门' },
  { key: 'anime', title: '热门动漫', source: 'tmdb', type: 'tv', sort: 'popularity.desc', genre: '16' },
  { key: 'top-tv', title: '高分剧', source: 'tmdb', type: 'tv', sort: 'vote_average.desc' },
  { key: 'top-movie', title: '高分电影', source: 'tmdb', type: 'movie', sort: 'vote_average.desc' },
];

const loading = ref(true);
const searching = ref(false);
const searchMode = ref(false);
const keyword = ref('');
const items = ref([]);
const errorMessage = ref('');
const opening = ref(false);
const searchType = ref('all');
const searchTabs = [
  { value: 'all', label: '全部' },
  { value: 'movie', label: '电影' },
  { value: 'series', label: '电视剧' },
  { value: 'collection', label: '合集' },
];
const filteredItems = computed(() =>
  searchType.value === 'all' ? items.value : items.value.filter((item) => item.type === searchType.value),
);
const sections = ref(SECTION_DEFS.map((def) => ({ ...def, items: [] })));

function sectionParams(def, page = 1, pageSize = 14) {
  const params = { source: def.source, type: def.type, page, pageSize };
  if (def.source === 'tmdb') {
    if (def.sort) params.sort = def.sort;
    if (def.genre) params.genre = def.genre;
  } else {
    params.tag = def.tag || '热门';
  }
  return params;
}

async function loadSections() {
  loading.value = true;
  errorMessage.value = '';
  const results = await Promise.allSettled(
    sections.value.map((section) => api.discover.feed(sectionParams(section))),
  );
  sections.value.forEach((section, index) => {
    const result = results[index];
    // 横向每区固定展示一屏左右（TMDB trending 会忽略 pageSize，这里兜底截断）
    section.items = result.status === 'fulfilled' ? (result.value.items || []).slice(0, 14) : [];
    if (result.status === 'rejected' && index === 0) errorMessage.value = result.reason?.message || '加载失败';
  });
  loading.value = false;
}

function openList(section) {
  const query = {
    source: section.source,
    type: section.type,
    title: section.title,
  };
  if (section.source === 'tmdb') {
    query.sort = section.sort || 'trending';
    if (section.genre) query.genre = section.genre;
  } else query.tag = section.tag || '热门';
  router.push({ path: '/online/list', query });
}

function reload() {
  searchMode.value = false;
  keyword.value = '';
  loadSections();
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
    items.value = result.items || [];
    if (!items.value.length) ElMessage.info('没有找到匹配的影视');
  } catch (error) {
    errorMessage.value = error.message;
    items.value = [];
  } finally {
    searching.value = false;
  }
}

function exitSearch() {
  searchMode.value = false;
  keyword.value = '';
  items.value = [];
}

async function openItem(item) {
  if (item?.type === 'collection' && item.tmdbId) {
    try {
      const result = await api.movieCollections.resolve(item.tmdbId);
      router.push({ name: 'collection-detail', params: { id: result.collection.id } });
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
  await loadSections();
});
</script>

<style scoped>
.online-search-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--ph-bg, var(--color-background-page));
  padding: 10px 0;
  border-bottom: 1px solid var(--ph-border, var(--color-border-tertiary));
  margin-bottom: 18px;
}
.online-search-inner {
  display: flex;
  gap: 10px;
  align-items: center;
}
.online-search-inner :deep(.el-input) { flex: 1; width: auto; }
.online-content { min-height: 40vh; }

.search-tabs { display: flex; gap: 8px; margin: 4px 0 14px; }
.search-tab {
  border: 1px solid var(--ph-border); background: transparent; color: var(--ph-text-2);
  font-size: 12.5px; padding: 5px 16px; border-radius: 16px; cursor: pointer;
}
.search-tab:hover { border-color: var(--ph-accent); }
.search-tab.is-active { background: var(--ph-accent); color: #fff; border-color: var(--ph-accent); }

.rail-section { margin-bottom: 26px; }
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.section-title {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 15px;
  font-weight: 700;
  margin: 0;
  line-height: 1.2;
}
.section-count { font-size: 12.5px; font-weight: 400; color: var(--ph-text-3); }
.section-bar {
  display: inline-block;
  width: 3px;
  height: 15px;
  border-radius: 2px;
  background: var(--ph-accent);
}
.section-bar.douban { background: #2ea44f; }
.more-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: none;
  background: none;
  color: var(--ph-text-3);
  font-size: 12.5px;
  cursor: pointer;
  padding: 4px 2px;
}
.more-link:hover { color: var(--ph-accent); }

.rail {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scroll-snap-type: x proximity;
  padding: 2px 2px 10px;
}
.rail::-webkit-scrollbar { height: 6px; }
.rail::-webkit-scrollbar-thumb { background: var(--ph-border-strong, var(--ph-border)); border-radius: 3px; }
.rail-card {
  flex: 0 0 132px;
  scroll-snap-align: start;
  cursor: pointer;
  border-radius: 8px;
  overflow: hidden;
  transition: transform 0.18s ease;
}
/* 横排海报高度比标准 2:3 再高 20%（宽高比 5:9） */
.rail-card :deep(.feed-cover) { aspect-ratio: 5 / 9; }
.rail-card :deep(.el-skeleton-item) { aspect-ratio: 5 / 9 !important; }
.rail-card:hover { transform: translateY(-3px); }
.rail-empty { padding: 20px 0; font-size: 12.5px; }

.poster-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 1400px) { .poster-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 1100px) { .poster-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .poster-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 520px) { .poster-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }

.error-block {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  color: var(--ph-warn);
  font-size: 12.5px;
  margin-bottom: 18px;
}
.error-block p { margin: 4px 0 0; }
</style>
