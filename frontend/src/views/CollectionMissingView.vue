<template>
  <div>
    <PageHeader v-if="!embedded" title="合集中缺失的电影" description="TMDB 合集里有、但本地媒体库还没入库的影片。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad" style="margin-bottom: 16px">
      <div class="ph-row wrap" style="gap: 10px">
        <el-select
          v-model="query.collectionId"
          placeholder="全部合集"
          clearable
          filterable
          style="width: 260px"
          @change="reload"
        >
          <el-option v-for="item in collectionOptions" :key="item.id" :label="`${item.name}（缺 ${item.missingCount}）`" :value="item.id" />
        </el-select>
        <span class="ph-muted" style="font-size: 14px">共 {{ total }} 部缺失</span>
      </div>
    </div>

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else-if="items.length" class="missing-grid">
      <div v-for="item in items" :key="item.id" class="missing-card">
        <div class="missing-cover" @click="searchItem(item)">
          <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.title" loading="lazy" @error="$event.target.style.display = 'none'" />
          <div class="missing-cover-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
          <div class="missing-caption">
            <div class="missing-title" :title="item.title">{{ item.title || '未命名' }}</div>
            <div class="missing-sub">
              {{ item.year || '年份未知' }}
              <template v-if="item.collectionName">
                · <a href="javascript:void(0)" class="coll-link" @click.stop="openCollection(item.collectionId)">{{ item.collectionName }}</a>
              </template>
            </div>
          </div>
        </div>
        <div class="missing-meta">
          <div class="missing-actions">
            <el-button size="small" type="primary" plain @click="searchItem(item)">找资源</el-button>
            <a
              class="tmdb-link"
              :href="`https://www.themoviedb.org/movie/${item.tmdbMovieId}`"
              target="_blank"
              rel="noopener"
            >TMDB</a>
          </div>
        </div>
      </div>
    </div>

    <EmptyState
      v-else
      title="没有缺失的合集影片"
      description="要么合集已经收全，要么还没有合集数据。可以先到「电影合集」页从 TMDB 拉取合集。"
    />

    <div v-if="items.length" class="ph-row" style="justify-content: center; margin-top: 20px">
      <span v-if="loadingMore" class="ph-muted">加载中…</span>
      <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
      <span v-else class="ph-muted">已加载全部 {{ total }} 部</span>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';
import { openInNewTab } from '../utils/discoverOpen.js';

defineProps({
  /** 作为「缺失」页内嵌 tab 时隐藏页面标题 */
  embedded: { type: Boolean, default: false },
});

const router = useRouter();
const loading = ref(true);
const loadingMore = ref(false);
const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const collectionOptions = ref([]);
const query = reactive({ collectionId: null, page: 1, pageSize: 48 });

async function load({ append = false } = {}) {
  if (append) loadingMore.value = true;
  else loading.value = true;
  try {
    const result = await api.movieCollections.missing({
      collectionId: query.collectionId || undefined,
      page: query.page,
      pageSize: query.pageSize,
    });
    if (append) {
      const seen = new Set(items.value.map((item) => item.id));
      for (const item of result.items) if (!seen.has(item.id)) items.value.push(item);
    } else {
      items.value = result.items;
    }
    total.value = result.total;
    totalPages.value = result.totalPages;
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

function reload() {
  query.page = 1;
  load();
}

function openCollection(id) {
  if (id) openInNewTab(router, `/collections/${id}`);
}

function searchItem(item) {
  if (item.tmdbMovieId) {
    openInNewTab(router, { name: 'media-tmdb', params: { type: 'movie', tmdbId: String(item.tmdbMovieId) } });
  } else {
    router.push({ path: '/online', query: { q: item.title || '' } });
  }
}

async function loadCollections() {
  try {
    const result = await api.movieCollections.list({ pageSize: 100, onlyMissing: 'true' });
    collectionOptions.value = result.items;
  } catch {
    collectionOptions.value = [];
  }
}

onMounted(async () => {
  await Promise.all([load(), loadCollections()]);
});
</script>

<style scoped>
/* 与影视库海报墙统一：6列/gap14/断点 1100-900-800-560 */
.missing-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 1100px) { .missing-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 900px) { .missing-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .missing-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 560px) { .missing-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.missing-card {
  border: 1px dashed var(--ph-danger);
  border-radius: 10px;
  overflow: hidden;
  background: var(--ph-danger-soft, var(--ph-panel));
}
.missing-cover {
  position: relative;
  cursor: pointer;
  aspect-ratio: 2 / 3;
  background: var(--ph-panel-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.missing-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.missing-cover-fallback {
  font-size: 22px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.missing-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 30px 10px 9px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.86));
}
.missing-meta {
  padding: 9px 11px 11px;
}
.missing-title {
  font-size: 14.5px;
  font-weight: 600;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.missing-sub {
  font-size: 14px;
  color: rgba(255, 255, 255, 0.82);
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.coll-link {
  color: #9db9ff;
  text-decoration: none;
}
.missing-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.tmdb-link {
  font-size: 14.5px;
  color: var(--ph-accent);
  text-decoration: none;
}
</style>
