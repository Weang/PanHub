<template>
  <div>
    <PageHeader title="合集中缺失的电影" description="TMDB 合集里有、但本地媒体库还没入库的影片。">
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
        <span class="ph-muted" style="font-size: 12px">共 {{ total }} 部缺失</span>
      </div>
    </div>

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else-if="items.length" class="missing-grid">
      <div v-for="item in items" :key="item.id" class="missing-card">
        <div class="missing-cover">
          <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.title" loading="lazy" @error="$event.target.style.display = 'none'" />
          <div class="missing-cover-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
        </div>
        <div class="missing-meta">
          <div class="missing-title" :title="item.title">{{ item.title || '未命名' }}</div>
          <div class="missing-sub">
            {{ item.year || '年份未知' }}
            <template v-if="item.collectionName">
              · <router-link :to="`/collections/${item.collectionId}`" class="coll-link">{{ item.collectionName }}</router-link>
            </template>
          </div>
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

    <div v-if="totalPages > 1" class="ph-row" style="justify-content: center; margin-top: 20px">
      <el-pagination
        v-model:current-page="query.page"
        :page-size="query.pageSize"
        :total="total"
        layout="prev, pager, next"
        @current-change="load"
      />
    </div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';

const router = useRouter();
const loading = ref(true);
const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const collectionOptions = ref([]);
const query = reactive({ collectionId: null, page: 1, pageSize: 48 });

async function load() {
  loading.value = true;
  try {
    const result = await api.movieCollections.missing({
      collectionId: query.collectionId || undefined,
      page: query.page,
      pageSize: query.pageSize,
    });
    items.value = result.items;
    total.value = result.total;
    totalPages.value = result.totalPages;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

function reload() {
  query.page = 1;
  load();
}

function searchItem(item) {
  router.push({ path: '/search', query: { q: item.title || '', tmdbId: item.tmdbMovieId, type: 'movie' } });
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
.missing-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
}
.missing-card {
  border: 1px dashed var(--ph-danger);
  border-radius: 10px;
  overflow: hidden;
  background: var(--ph-danger-soft, var(--ph-panel));
}
.missing-cover {
  position: relative;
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
  font-size: 20px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.missing-meta {
  padding: 9px 11px 11px;
}
.missing-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.missing-sub {
  font-size: 11px;
  color: var(--ph-text-3);
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.coll-link {
  color: var(--ph-accent);
  text-decoration: none;
}
.missing-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.tmdb-link {
  font-size: 11.5px;
  color: var(--ph-accent);
  text-decoration: none;
}
</style>
