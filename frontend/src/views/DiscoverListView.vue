<template>
  <div>
    <PageHeader :title="sectionTitle" description="浏览该榜单的完整影视列表，可切换筛选条件。" />

    <!-- 筛选：TMDB 用排序/风格/地区/年代，豆瓣用标签 -->
    <div class="ph-card pad filter-card">
      <div class="source-row">
        <span class="filter-title">筛选条件</span>
        <span class="ph-spacer" />
        <span v-if="source === 'douban'" class="ph-muted source-hint">豆瓣标签一次只应用一个</span>
        <el-button size="small" text @click="resetFilters">重置</el-button>
      </div>
      <div class="tag-rows">
        <div v-if="!fixedType" class="tag-row">
          <span class="tag-label">类型</span>
          <div class="tag-items">
            <button v-for="t in [{ value: 'movie', label: '电影' }, { value: 'tv', label: '电视剧' }]" :key="t.value"
              type="button" class="tag-chip" :class="{ 'is-active': filters.type === t.value }" @click="switchType(t.value)">
              {{ t.label }}
            </button>
          </div>
        </div>

        <div v-if="source === 'tmdb'" class="tag-row">
          <span class="tag-label">排序</span>
          <div class="tag-items">
            <button v-for="s in sortOptions" :key="s.value" type="button" class="tag-chip"
              :class="{ 'is-active': filters.sort === s.value }" @click="pickSort(s.value)">{{ s.label }}</button>
          </div>
        </div>

        <div v-if="source === 'douban'" class="tag-row">
          <span class="tag-label">标签</span>
          <div class="tag-items">
            <button v-for="tag in doubanTags" :key="tag" type="button" class="tag-chip"
              :class="{ 'is-active': filters.tag === tag }" @click="pickDoubanTag(tag)">{{ tag }}</button>
          </div>
        </div>

        <div v-if="source === 'tmdb' && filters.type === 'tv'" class="tag-row">
          <span class="tag-label">状态</span>
          <div class="tag-items">
            <button type="button" class="tag-chip" :class="{ 'is-active': !filters.status }" @click="filters.status = ''; reload()">全部</button>
            <button v-for="s in tvStatusOptions" :key="s.value" type="button" class="tag-chip"
              :class="{ 'is-active': filters.status === s.value }" @click="filters.status = s.value; reload()">{{ s.label }}</button>
          </div>
        </div>
        <div v-else-if="source === 'douban' && filters.type === 'tv'" class="tag-row">
          <span class="tag-label">状态</span>
          <span class="ph-muted" style="font-size: 15px; padding-top: 6px">豆瓣源不提供播出状态，无法按状态筛选</span>
        </div>

        <template v-if="source === 'tmdb'">
          <div class="tag-row">
            <span class="tag-label">风格</span>
            <div class="tag-items">
              <button type="button" class="tag-chip" :class="{ 'is-active': !filters.genre }" @click="filters.genre = ''; reload()">全部</button>
              <button v-for="g in genreOptions" :key="g.value" type="button" class="tag-chip"
                :class="{ 'is-active': filters.genre === g.value }" @click="filters.genre = g.value; reload()">{{ g.label }}</button>
            </div>
          </div>
          <div class="tag-row">
            <span class="tag-label">地区</span>
            <div class="tag-items">
              <button type="button" class="tag-chip" :class="{ 'is-active': !filters.region }" @click="filters.region = ''; reload()">全部</button>
              <button v-for="r in regionOptions" :key="r.value" type="button" class="tag-chip"
                :class="{ 'is-active': filters.region === r.value }" @click="filters.region = r.value; reload()">{{ r.label }}</button>
            </div>
          </div>
          <div class="tag-row">
            <span class="tag-label">年代</span>
            <div class="tag-items">
              <button type="button" class="tag-chip" :class="{ 'is-active': !filters.decade }" @click="filters.decade = ''; reload()">全部</button>
              <button v-for="d in decadeOptions" :key="d.value" type="button" class="tag-chip"
                :class="{ 'is-active': filters.decade === d.value }" @click="filters.decade = d.value; reload()">{{ d.label }}</button>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div v-if="errorMessage" class="ph-card pad error-block">
      <el-icon><Warning /></el-icon>
      <div><b>{{ errorMessage }}</b><p>豆瓣接口可能限流，TMDB 需配置 API Key，可点刷新重试。</p></div>
    </div>

    <div v-if="loading" class="poster-grid">
      <div v-for="n in 18" :key="n" class="ph-card" style="overflow: hidden">
        <el-skeleton animated>
          <template #template>
            <el-skeleton-item variant="image" style="width: 100%; aspect-ratio: 2 / 3" />
            <div style="padding: 10px"><el-skeleton-item variant="text" style="width: 80%" /></div>
          </template>
        </el-skeleton>
      </div>
    </div>
    <div v-else-if="items.length" class="poster-grid">
      <div v-for="item in items" :key="feedItemKey(item)" class="feed-card" @click="openItem(item)">
        <FeedPoster :item="item" />
      </div>
    </div>
    <EmptyState v-else :icon="Film" title="暂无数据" description="检查数据源配置或调整筛选条件。" />

    <div class="load-more">
      <span v-if="loadingMore" class="ph-muted">加载中…</span>
      <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
      <span v-else-if="items.length" class="ph-muted">已加载全部</span>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onActivated, onDeactivated, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { skipNextScroll } from '../router/index.js';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import FeedPoster from '../components/FeedPoster.vue';
import { Film, Warning } from '@element-plus/icons-vue';
import { api } from '../api/index.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';
import { feedItemKey, openDiscoverItem } from '../utils/discoverOpen.js';

// 显式命名，供 MainLayout 的 KeepAlive 精确缓存该页面（进详情再返回不重新加载）
defineOptions({ name: 'DiscoverListView' });

// 离开列表前记录滚动位置，返回时恢复（KeepAlive 下组件不重新 mount）
let savedScrollY = 0;

const router = useRouter();
const route = useRoute();

const source = ref(String(route.query.source || 'tmdb'));
const sectionTitle = ref(String(route.query.title || (source.value === 'douban' ? '豆瓣榜单' : 'TMDB 榜单')));
// 分区入口进入时类型已固定，隐藏另一类型按钮（如 TMDB热门电视剧 不显示电影）
const fixedType = ref(route.query.fixedType === '1' || route.query.fixedType === true);
const loading = ref(true);
const loadingMore = ref(false);
const opening = ref(false);
const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const errorMessage = ref('');
const options = ref({});

const filters = reactive({
  type: String(route.query.type || 'movie'),
  sort: String(route.query.sort || 'trending'),
  tag: String(route.query.tag || '热门'),
  genre: String(route.query.genre || ''),
  region: String(route.query.region || ''),
  decade: String(route.query.decade || ''),
  // 剧集播出状态：ended=已完结 / ongoing=连载中 / upcoming=未播出
  status: String(route.query.status || ''),
  page: Math.max(Number(route.query.page) || 1, 1),
});

// 正常从 /discover/options 取；接口失败时用同一组 slug 兜底，至少筛选按钮还在
const FALLBACK_TV_STATUSES = [
  { value: 'ended', label: '已完结' },
  { value: 'ongoing', label: '连载中' },
  { value: 'upcoming', label: '未播出' },
];
const tvStatusOptions = computed(() =>
  options.value.tvStatuses?.length ? options.value.tvStatuses : FALLBACK_TV_STATUSES,
);

/** 把当前筛选与页码同步到 URL，保证进详情再返回时状态不丢 */
function syncQuery() {
  const query = {
    source: source.value,
    title: sectionTitle.value,
    type: filters.type,
    page: String(filters.page),
  };
  if (fixedType.value) query.fixedType = '1';
  if (source.value === 'tmdb') {
    if (filters.sort) query.sort = filters.sort;
    if (filters.type === 'tv' && filters.status) query.status = filters.status;
    if (filters.genre) query.genre = filters.genre;
    if (filters.region) query.region = filters.region;
    if (filters.decade) query.decade = filters.decade;
  } else if (filters.tag) {
    query.tag = filters.tag;
  }
  // 只有 URL 真的变化才标记跳过滚动（否则标志会残留到下次正常导航）
  const target = router.resolve({ path: '/online/list', query }).fullPath;
  if (target !== route.fullPath) {
    skipNextScroll();
    router.replace({ path: '/online/list', query });
  }
}

const sortOptions = computed(() => options.value.sorts || []);
const genreOptions = computed(() => options.value.genres?.[filters.type === 'tv' ? 'tv' : 'movie'] || []);
const regionOptions = computed(() => options.value.regions || []);
const decadeOptions = computed(() => options.value.decades || []);
const doubanTags = computed(() =>
  source.value === 'douban'
    ? (options.value.douban?.[filters.type === 'tv' ? 'tv' : 'movie'] || ['热门'])
    : [],
);

function feedParams() {
  const params = { source: source.value, type: filters.type, page: filters.page, pageSize: 20 };
  if (source.value === 'tmdb') {
    if (filters.sort) params.sort = filters.sort;
    if (filters.type === 'tv' && filters.status) params.status = filters.status;
    if (filters.genre) params.genre = filters.genre;
    if (filters.region) params.region = filters.region;
    if (filters.decade) params.decade = filters.decade;
  } else {
    params.tag = filters.tag || '热门';
  }
  return params;
}

async function load({ append = false } = {}) {
  if (append) loadingMore.value = true;
  else loading.value = true;
  errorMessage.value = '';
  try {
    const result = await api.discover.feed(feedParams());
    if (append) {
      const seen = new Set(items.value.map(feedItemKey));
      for (const item of result.items || []) {
        const key = feedItemKey(item);
        if (!seen.has(key)) { items.value.push(item); seen.add(key); }
      }
    } else {
      items.value = result.items || [];
    }
    total.value = result.total || items.value.length;
    totalPages.value = result.totalPages || 1;
  } catch (error) {
    errorMessage.value = error.message;
    if (!append) { items.value = []; total.value = 0; }
  } finally {
    loading.value = false;
    loadingMore.value = false;
    // 每次加载（含翻页）后同步状态到 URL，返回列表时可完整恢复
    syncQuery();
  }
}

const hasMore = computed(() => filters.page < totalPages.value);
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

function reload() { filters.page = 1; load(); }
function switchType(value) {
  filters.type = value;
  // 风格(genre)的 ID 与类型绑定，换类型后旧 ID 不适用需清空；排序/标签保留用户选择
  filters.genre = '';
  // 状态只对剧集有效，切到电影时清掉，避免隐藏的旧筛选影响下一次进入剧集
  if (value !== 'tv') filters.status = '';
  reload();
}
function pickSort(value) { filters.sort = value; reload(); }
function pickDoubanTag(tag) { filters.tag = tag; reload(); }
function resetFilters() {
  filters.sort = 'trending';
  filters.tag = '热门';
  filters.genre = '';
  filters.region = '';
  filters.decade = '';
  filters.status = '';
  reload();
}
function openItem(item) { openDiscoverItem(item, router, opening); }

onMounted(async () => {
  try { options.value = await api.discover.options(); } catch { options.value = {}; }
  await load();
});

// KeepAlive 缓存：进详情再返回时组件不重新 mount，数据与页码都保留；仅恢复滚动位置
onDeactivated(() => {
  savedScrollY = window.scrollY;
});
onActivated(async () => {
  await nextTick();
  // 从详情返回：URL 与当前筛选一致，直接恢复滚动位置，不重新加载
  const q = route.query;
  const qFixedType = q.fixedType === '1' || q.fixedType === true;
  const queryChanged =
    qFixedType !== fixedType.value ||
    String(q.source || 'tmdb') !== source.value ||
    String(q.type || 'movie') !== filters.type ||
    String(q.page || 1) !== String(filters.page) ||
    (source.value === 'tmdb' && (
      String(q.sort || 'trending') !== filters.sort ||
      String(q.genre || '') !== filters.genre ||
      String(q.status || '') !== filters.status
    )) ||
    (source.value === 'douban' && String(q.tag || '热门') !== filters.tag);
  if (queryChanged) {
    // 带新筛选参数进入（而非从详情返回）：同步并重新加载
    fixedType.value = qFixedType;
    filters.type = String(q.type || 'movie');
    filters.sort = String(q.sort || 'trending');
    filters.genre = String(q.genre || '');
    filters.status = String(q.source || 'tmdb') === 'tmdb' && String(q.type || 'movie') === 'tv'
      ? String(q.status || '')
      : '';
    filters.page = Math.max(Number(q.page) || 1, 1);
    savedScrollY = 0;
    await load();
  }
  window.scrollTo(0, savedScrollY);
});
</script>

<style scoped>
.filter-card { margin-bottom: 14px; }
.source-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.filter-title { font-weight: 600; font-size: 17px; }
.source-hint { font-size: 15px; }
.tag-rows { display: flex; flex-direction: column; gap: 12px; }
.tag-row { display: flex; align-items: flex-start; gap: 14px; }
.tag-label { flex: none; width: 44px; font-size: 16px; color: var(--ph-text-3); padding-top: 6px; }
.tag-items { display: flex; flex-wrap: wrap; gap: 10px; }
.tag-chip {
  border: 1px solid var(--ph-border);
  background: transparent;
  color: var(--ph-text-2);
  font-size: 15.5px;
  padding: 5px 14px;
  border-radius: 14px;
  cursor: pointer;
}
.tag-chip:hover { border-color: var(--ph-accent); }
.tag-chip.is-active { background: var(--ph-accent); color: #fff; border-color: var(--ph-accent); }
/* poster-grid 使用全局统一标准：6列/gap14/断点 1100-900-800-560 */
.load-more { text-align: center; padding: 18px 0; font-size: 14.5px; }
.error-block { display: flex; gap: 10px; align-items: flex-start; color: var(--ph-warn); font-size: 14.5px; margin-bottom: 14px; }
.error-block p { margin: 4px 0 0; }
</style>
