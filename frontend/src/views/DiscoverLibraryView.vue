<template>
  <div>
    <PageHeader title="在线影视" description="搜索影视、浏览 TMDB 与豆瓣热门榜单，点进详情查看在库情况与添加入库。">
      <template #actions>
        <el-button :loading="loading || searching" @click="reload">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
      </template>
    </PageHeader>

    <!-- 影视搜索 -->
    <div class="ph-card pad online-search-card">
      <div class="search-row">
        <el-input
          v-model="keyword"
          placeholder="搜索影视名称，例如：沙丘 / 三体 / 飞驰人生"
          size="large"
          clearable
          @keyup.enter="runSearch"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" size="large" :loading="searching" @click="runSearch">搜索</el-button>
        <el-button v-if="searchMode" size="large" @click="exitSearch">退出搜索</el-button>
      </div>
    </div>

    <!-- 数据源切换：置顶主榜单入口（TMDB / 豆瓣） -->
    <div v-if="!searchMode" class="source-tabs">
      <button
        type="button"
        class="source-tab"
        :class="{ 'is-active': filters.source === 'tmdb' }"
        @click="switchSource('tmdb')"
      >
        <span class="source-tab-mark tmdb">T</span>
        <span class="source-tab-text">
          <b>TMDB 榜单</b>
          <small>全球影视数据库 · 可入库</small>
        </span>
      </button>
      <button
        type="button"
        class="source-tab"
        :class="{ 'is-active': filters.source === 'douban' }"
        @click="switchSource('douban')"
      >
        <span class="source-tab-mark douban">豆</span>
        <span class="source-tab-text">
          <b>豆瓣榜单</b>
          <small>华语口碑榜单 · 发现用</small>
        </span>
      </button>
    </div>

    <!-- 筛选：独立组件卡片 -->
    <div class="ph-card pad filter-card">
      <div class="source-row">
        <span class="filter-title">筛选条件</span>
        <span class="ph-spacer" />
        <span class="ph-muted source-hint">
          <template v-if="searchMode">搜索结果 {{ items.length }} 条</template>
          <template v-else-if="filters.source === 'douban'">豆瓣热门 · 一次只应用一个标签</template>
          <template v-else>共 {{ total }} 条</template>
        </span>
        <el-button size="small" text @click="resetFilters">重置</el-button>
      </div>

      <!-- 标签式分类：类型 / 排序 / 风格 / 地区 / 年代 -->
      <div class="tag-rows">
        <div class="tag-row">
          <span class="tag-label">类型</span>
          <div class="tag-items">
            <button
              v-for="item in typeOptions"
              :key="item.value"
              type="button"
              class="tag-chip"
              :class="{ 'is-active': filters.type === item.value }"
              @click="switchType(item.value)"
            >{{ item.label }}</button>
          </div>
        </div>

        <div v-if="filters.source === 'tmdb'" class="tag-row">
          <span class="tag-label">排序</span>
          <div class="tag-items">
            <button
              v-for="item in sortOptions"
              :key="item.value"
              type="button"
              class="tag-chip"
              :class="{ 'is-active': filters.sort === item.value }"
              @click="pickSort(item.value)"
            >{{ item.label }}</button>
          </div>
        </div>

        <div class="tag-row">
          <span class="tag-label">风格</span>
          <div class="tag-items">
            <button type="button" class="tag-chip" :class="{ 'is-active': isAllActive('genre') }" @click="pickTag('genre', null)">全部</button>
            <button
              v-for="item in genreOptions"
              :key="item.value"
              type="button"
              class="tag-chip"
              :class="{ 'is-active': isTagActive('genre', item) }"
              @click="pickTag('genre', item)"
            >{{ item.label }}</button>
          </div>
        </div>

        <div class="tag-row">
          <span class="tag-label">地区</span>
          <div class="tag-items">
            <button type="button" class="tag-chip" :class="{ 'is-active': isAllActive('region') }" @click="pickTag('region', null)">全部</button>
            <button
              v-for="item in regionOptions"
              :key="item.value"
              type="button"
              class="tag-chip"
              :class="{ 'is-active': isTagActive('region', item) }"
              @click="pickTag('region', item)"
            >{{ item.label }}</button>
          </div>
        </div>

        <div class="tag-row">
          <span class="tag-label">年代</span>
          <div class="tag-items">
            <button type="button" class="tag-chip" :class="{ 'is-active': isAllActive('decade') }" @click="pickTag('decade', null)">全部</button>
            <button
              v-for="item in decadeOptions"
              :key="item.value"
              type="button"
              class="tag-chip"
              :class="{ 'is-active': isTagActive('decade', item) }"
              @click="pickTag('decade', item)"
            >{{ item.label }}</button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="errorMessage" class="ph-card pad error-block">
      <el-icon><Warning /></el-icon>
      <div>
        <b>{{ errorMessage }}</b>
        <p v-if="filters.source === 'douban'">豆瓣接口为非官方 JSON 接口，可能限流或变更；可切换回 TMDB 继续浏览。</p>
      </div>
    </div>

    <div v-if="loading || searching" class="poster-grid" style="margin-top: 14px">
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

    <div v-else-if="items.length" class="poster-grid" style="margin-top: 14px">
      <div v-for="item in items" :key="`${item.source}-${item.tmdbId || item.doubanId}`" class="feed-card" @click="openItem(item)">
        <div class="feed-cover">
          <div class="feed-cover-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
          <img
            v-if="item.posterUrl"
            :src="item.posterUrl"
            :alt="item.title"
            loading="lazy"
            referrerpolicy="no-referrer"
            @error="$event.target.style.display = 'none'"
          />
          <span v-if="item.rating" class="feed-rating">{{ item.rating.toFixed(1) }}</span>
          <span v-if="item.source === 'douban'" class="feed-source douban">豆瓣</span>
          <span v-else-if="item.local" class="feed-source local">已入库</span>
          <span v-else class="feed-source tmdb">TMDB</span>
          <div class="feed-caption">
            <div class="feed-title" :title="item.title">{{ item.title }}</div>
            <div class="feed-sub">
              {{ item.year || (item.type === 'series' ? '剧集' : '电影') }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <EmptyState
      v-else
      :icon="Film"
      :title="searchMode ? '没有匹配的影视' : '暂无数据'"
      :description="searchMode ? '换个关键词试试。' : '检查 TMDB 配置或切换数据源。'"
    />

    <div v-if="!searchMode && items.length" class="load-more">
      <span v-if="loadingMore" class="ph-muted">加载中…</span>
      <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
      <span v-else class="ph-muted">已加载全部</span>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Film, Refresh, Search, Warning } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';

const router = useRouter();
const route = useRoute();

const loading = ref(true);
const loadingMore = ref(false);
const searching = ref(false);
const opening = ref(false);
const searchMode = ref(false);
const keyword = ref('');
const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const errorMessage = ref('');
const options = ref({});

const filters = reactive({
  source: 'tmdb',
  type: 'all',
  sort: 'popularity.desc',
  genre: '',
  region: '',
  decade: '',
  tag: '',
  page: 1,
});

const typeOptions = computed(() => [
  { value: 'all', label: '全部类型' },
  ...(options.value.types || [
    { value: 'movie', label: '电影' },
    { value: 'tv', label: '电视剧' },
  ]),
]);
const sortOptions = computed(() => options.value.sorts || []);
const decadeOptions = computed(() => options.value.decades || []);
const regionOptions = computed(() => options.value.regions || []);

// TMDB 用真实 genre id；豆瓣只支持中文 tag，用完整标签清单
const genreOptions = computed(() => {
  if (filters.source === 'douban') {
    return (options.value.doubanGenres || []).map((tag) => ({ value: tag, label: tag, tag }));
  }
  if (filters.type === 'all') {
    const movieGenres = options.value.genres?.movie || [];
    const tvGenres = options.value.genres?.tv || [];
    const merged = new Map();
    for (const genre of [...movieGenres, ...tvGenres]) if (!merged.has(genre.value)) merged.set(genre.value, genre);
    return [...merged.values()];
  }
  return options.value.genres?.[filters.type] || [];
});

// 豆瓣三个标签维度共用一个 tag（接口只支持单 tag），TMDB 各维度独立
const isDouban = computed(() => filters.source === 'douban');
const currentTag = computed(() => filters.tag || '');

function isAllActive(dim) {
  if (isDouban.value) return !currentTag.value;
  return !filters[dim];
}

function isTagActive(dim, item) {
  if (!item) return false;
  if (isDouban.value) {
    const tag = item.tag || item.label;
    return Boolean(currentTag.value) && currentTag.value === tag;
  }
  return filters[dim] === item.value;
}

async function loadOptions() {
  try {
    options.value = await api.discover.options();
  } catch {
    options.value = {};
  }
}

function feedParams() {
  const params = { source: filters.source, type: filters.type, page: filters.page, pageSize: 20 };
  if (filters.source === 'tmdb') {
    if (filters.sort) params.sort = filters.sort;
    if (filters.genre) params.genre = filters.genre;
    if (filters.region) params.region = filters.region;
    if (filters.decade) params.decade = filters.decade;
  } else {
    params.tag = filters.tag || '热门';
  }
  return params;
}

async function load({ append = false } = {}) {
  if (searchMode.value) return;
  if (append) loadingMore.value = true;
  else loading.value = true;
  errorMessage.value = '';
  try {
    const result = await api.discover.feed(feedParams());
    if (append) {
      const seen = new Set(items.value.map((item) => `${item.source}-${item.tmdbId || item.doubanId}`));
      for (const item of result.items || []) {
        const key = `${item.source}-${item.tmdbId || item.doubanId}`;
        if (!seen.has(key)) items.value.push(item);
      }
    } else {
      items.value = result.items || [];
    }
    total.value = result.total || items.value.length;
    totalPages.value = result.totalPages || 1;
  } catch (error) {
    errorMessage.value = error.message;
    if (!append) {
      items.value = [];
      total.value = 0;
    }
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

const hasMore = computed(() => !searchMode.value && filters.page < totalPages.value);

function loadMore() {
  if (loading.value || loadingMore.value || searchMode.value || !hasMore.value) return;
  filters.page += 1;
  load({ append: true });
}

useInfiniteScroll({
  loading: computed(() => loading.value || loadingMore.value),
  hasMore,
  onLoadMore: loadMore,
});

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
    const result = await api.discover.search({
      q,
      // all 时不传 type，后端同时搜电影和剧集；否则剧集在「全部类型」下被漏掉
      ...(filters.type === 'all' ? {} : { type: filters.type === 'tv' ? 'tv' : 'movie' }),
    });
    items.value = result.items || [];
    if (!items.value.length) ElMessage.info('没有找到匹配的影视');
  } catch (error) {
    errorMessage.value = error.message;
    items.value = [];
  } finally {
    searching.value = false;
    // 带关键词直达时不会走 load()，这里兜底关掉骨架屏
    loading.value = false;
  }
}

function exitSearch() {
  if (!searchMode.value) return;
  searchMode.value = false;
  keyword.value = '';
  filters.page = 1;
  load();
}

function reload() {
  filters.page = 1;
  searchMode.value = false;
  load();
}

function switchType(value) {
  filters.type = value;
  // 切类型后 genre id 属于另一套体系，清空避免串味
  filters.genre = '';
  filters.tag = '';
  reload();
}

function pickSort(value) {
  filters.sort = value;
  reload();
}

function pickTag(dim, item) {
  if (isDouban.value) {
    // 豆瓣只支持单个 tag：点任一风格/地区/年代都落到同一个 tag，再点一次取消
    const tag = item?.tag || item?.label || '';
    filters.tag = tag && currentTag.value !== tag ? tag : '';
    filters.genre = '';
    filters.region = '';
    filters.decade = '';
  } else {
    const value = item?.value || '';
    filters[dim] = filters[dim] === value ? '' : value;
  }
  reload();
}

function onSourceChange() {
  filters.page = 1;
  filters.sort = 'popularity.desc';
  filters.genre = '';
  filters.region = '';
  filters.decade = '';
  filters.tag = '';
  load();
}

function switchSource(source) {
  if (filters.source === source) return;
  filters.source = source;
  searchMode.value = false;
  keyword.value = '';
  onSourceChange();
}

function resetFilters() {
  filters.sort = 'popularity.desc';
  filters.genre = '';
  filters.region = '';
  filters.decade = '';
  filters.tag = '';
  reload();
}

async function openItem(item) {
  if (item.source === 'tmdb') {
    router.push(`/media/tmdb/${item.type === 'series' ? 'series' : 'movie'}/${item.tmdbId}`);
    return;
  }
  // 豆瓣条目没有 TMDB ID：先按标题在 TMDB 匹配，匹配到就跳影视详情；匹配不到直接用豆瓣，不阻塞
  if (opening.value) return;
  const title = String(item.title || '').trim();
  if (!title) {
    ElMessage.warning('该条目缺少标题，无法打开影视详情');
    return;
  }
  const fallbackToDouban = () => {
    const url = item.url || `https://search.douban.com/movie/subject_search?search_text=${encodeURIComponent(title)}`;
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    // 异步后弹窗可能被拦截，兜底当前页跳转
    if (!win) window.location.href = url;
  };
  opening.value = true;
  try {
    const hintType = item.type === 'series' ? 'tv' : item.type === 'movie' ? 'movie' : 'all';
    const result = await api.discover.search({
      q: title,
      ...(hintType === 'all' ? {} : { type: hintType }),
    });
    const match = (result.items || []).find((candidate) => candidate.tmdbId);
    if (match) {
      router.push(`/media/tmdb/${match.type === 'series' ? 'series' : 'movie'}/${match.tmdbId}`);
    } else {
      fallbackToDouban();
    }
  } catch {
    // TMDB 未配置或调用失败时同样回退豆瓣
    fallbackToDouban();
  } finally {
    opening.value = false;
  }
}

onMounted(async () => {
  await loadOptions();
  // 支持从其它页面带关键词直达
  const initial = String(route.query.q || '').trim();
  if (initial) {
    keyword.value = initial;
    await runSearch();
    return;
  }
  await load();
});
</script>

<style scoped>
.source-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 14px;
}
.source-tab {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 15px 18px;
  border: 1px solid var(--ph-border);
  border-radius: 14px;
  background: var(--ph-panel);
  color: var(--ph-text);
  text-align: left;
  cursor: pointer;
  box-shadow: var(--ph-shadow-sm);
  transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.16s ease;
}
.source-tab:hover {
  transform: translateY(-2px);
  border-color: var(--ph-accent);
}
.source-tab.is-active {
  border-color: var(--ph-accent);
  background: var(--ph-accent-soft);
  box-shadow: var(--ph-shadow);
}
.source-tab-mark {
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: 12px;
  display: grid;
  place-items: center;
  color: #fff;
  font-size: 19px;
  font-weight: 800;
}
.source-tab-mark.tmdb {
  background: linear-gradient(135deg, #1b3fa8, #3d6bff);
}
.source-tab-mark.douban {
  background: linear-gradient(135deg, #1f9d55, #2ecb79);
  font-size: 17px;
}
.source-tab-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.source-tab-text b {
  font-size: 17px;
  font-weight: 700;
  line-height: 1.3;
}
.source-tab-text small {
  margin-top: 3px;
  font-size: 12px;
  color: var(--ph-text-3);
}
.filter-title {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ph-text);
}
.search-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 14px;
}
.online-search-card { margin-bottom: 14px; }
.search-row {
  display: flex;
  gap: 10px;
}
.search-row .el-input {
  flex: 1;
}
.search-hint {
  font-size: 12.5px;
  color: var(--ph-text-3);
}
.filter-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.source-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.source-hint {
  font-size: 12.5px;
}
.tag-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding-top: 4px;
  border-top: 1px dashed var(--ph-border);
}
.tag-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.tag-label {
  flex: 0 0 46px;
  font-size: 14px;
  font-weight: 600;
  color: var(--ph-text-2);
  line-height: 28px;
  text-align: justify;
  text-align-last: justify;
}
.tag-items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 4px;
  flex: 1;
  min-width: 0;
}
.tag-chip {
  border: none;
  background: transparent;
  color: var(--ph-text-2);
  font-size: 14px;
  line-height: 1;
  padding: 8px 14px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;
}
.tag-chip:hover {
  color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.tag-chip.is-active {
  color: #fff;
  background: var(--ph-accent);
  font-weight: 600;
}
.error-block {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  margin-top: 14px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ph-warn);
}
.error-block p {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--ph-text-3);
}
/* 榜单海报墙：桌面一行 6 个 */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 1100px) { .poster-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 900px) { .poster-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .poster-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 560px) { .poster-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.feed-card {
  cursor: pointer;
}
.feed-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  border-radius: 10px;
  overflow: hidden;
  background: var(--ph-panel-3);
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}
.feed-card:hover .feed-cover {
  transform: translateY(-3px);
  box-shadow: 0 10px 24px rgba(16, 22, 36, 0.16);
}
.feed-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.feed-cover-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.feed-rating {
  position: absolute;
  top: 7px;
  left: 7px;
  font-size: 12px;
  font-weight: 700;
  color: #fff;
  background: rgba(0, 0, 0, 0.62);
  border-radius: 5px;
  padding: 1px 6px;
}
.feed-source {
  position: absolute;
  top: 7px;
  right: 7px;
  font-size: 12.5px;
  border-radius: 4px;
  padding: 1px 6px;
  color: #fff;
  background: rgba(0, 0, 0, 0.58);
  z-index: 1;
}
.feed-source.douban {
  background: #2e9e44;
}
.feed-source.local {
  background: var(--ph-success);
}
.feed-source.tmdb {
  background: rgba(1, 180, 228, 0.9);
}
.feed-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 34px 9px 9px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.86));
}
.feed-title {
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.feed-sub {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.82);
  margin-top: 2px;
}
.load-more {
  display: flex;
  justify-content: center;
  margin-top: 18px;
  font-size: 12.5px;
}
@media (max-width: 640px) {
  .search-row {
    flex-direction: column;
  }
  .tag-label {
    flex-basis: 36px;
  }
}
</style>
