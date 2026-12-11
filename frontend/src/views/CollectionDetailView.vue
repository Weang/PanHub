<template>
  <div>
    <div class="ph-row" style="margin-bottom: 14px">
      <el-button text @click="$router.push('/collections')">
        <el-icon><Back /></el-icon>
        <span>返回合集</span>
      </el-button>
      <span class="ph-muted" style="font-size: 12px">合集详情</span>
    </div>

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="8" animated />
    </div>

    <template v-else-if="detail">
      <section class="ph-card detail-head">
        <div class="detail-poster">
          <img v-if="collection.posterUrl && !posterFailed" :src="collection.posterUrl" :alt="collection.name" @error="posterFailed = true" />
          <div v-else class="poster-fallback" style="position: absolute; inset: 0">{{ collection.name.slice(0, 4) }}</div>
        </div>
        <div class="detail-info">
          <h1 class="detail-title">{{ collection.name }}</h1>
          <div class="detail-sub">
            <template v-if="collection.originalName && collection.originalName !== collection.name">
              {{ collection.originalName }} ·
            </template>
            电影合集 · TMDB {{ collection.tmdbCollectionId }}
          </div>

          <div class="detail-tags">
            <span class="ph-chip accent">{{ items.length }} 部</span>
            <span class="ph-chip success">已入库 {{ ownedCount }}</span>
            <span v-if="missingCount" class="ph-chip danger">缺 {{ missingCount }} 部</span>
            <a
              class="ph-chip link-chip"
              :href="`https://www.themoviedb.org/collection/${collection.tmdbCollectionId}`"
              target="_blank"
              rel="noopener"
            >
              TMDB 页面
            </a>
          </div>

          <p v-if="collection.overview" class="detail-overview">{{ collection.overview }}</p>

          <div class="progress-wrap">
            <div class="progress-bar">
              <div class="progress-fill" :style="{ width: `${completeness}%` }" />
            </div>
            <span class="ph-muted" style="font-size: 12px">收集进度 {{ completeness }}%</span>
          </div>
        </div>
      </section>

      <section class="ph-card" style="margin-top: 18px">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Film /></el-icon>
            合集成员
          </span>
          <div class="ph-row" style="gap: 8px">
            <el-radio-group v-model="filter" size="small">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="missing">缺失</el-radio-button>
              <el-radio-button value="owned">已入库</el-radio-button>
            </el-radio-group>
            <el-button size="small" :loading="refreshing" @click="refreshOne">
              <el-icon><Refresh /></el-icon>
              <span>从 TMDB 刷新</span>
            </el-button>
          </div>
        </div>
        <div class="ph-card-body">
          <div v-if="!items.length" class="ph-muted">
            该合集还没有成员数据。点「从 TMDB 刷新」拉取完整成员列表。
          </div>
          <div v-else-if="!visibleItems.length" class="ph-muted">
            当前筛选下没有影片。
          </div>
          <div v-else class="member-grid">
            <div
              v-for="item in visibleItems"
              :key="item.id"
              class="member-card"
              :class="{ missing: !item.owned }"
              @click="openItem(item)"
            >
              <div class="member-cover">
                <img
                  v-if="item.posterUrl"
                  :src="item.posterUrl"
                  :alt="item.title"
                  loading="lazy"
                  @error="$event.target.style.display = 'none'"
                />
                <div class="member-cover-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
                <span class="member-badge" :class="item.owned ? 'ok' : 'miss'">
                  {{ item.owned ? '已入库' : '缺失' }}
                </span>
              </div>
              <div class="member-meta">
                <div class="member-title" :title="item.title">{{ item.title || '未命名' }}</div>
                <div class="member-sub">{{ item.year || '年份未知' }}</div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Back, Film, Refresh } from '@element-plus/icons-vue';
import { api } from '../api/index.js';

const route = useRoute();
const router = useRouter();
const loading = ref(true);
const refreshing = ref(false);
const detail = ref(null);
const posterFailed = ref(false);
const filter = ref('all');

const collection = computed(() => detail.value?.collection || { name: '' });
const items = computed(() => detail.value?.items || []);
const ownedCount = computed(() => items.value.filter((item) => item.owned).length);
const missingCount = computed(() => items.value.length - ownedCount.value);
const completeness = computed(() => {
  if (!items.value.length) return 0;
  return Math.round((ownedCount.value / items.value.length) * 100);
});
const visibleItems = computed(() => {
  if (filter.value === 'missing') return items.value.filter((item) => !item.owned);
  if (filter.value === 'owned') return items.value.filter((item) => item.owned);
  return items.value;
});

function openItem(item) {
  if (item.mediaItemId) {
    router.push(`/media/${item.mediaItemId}`);
    return;
  }
  // 缺失影片：带上标题跳到资源搜索，便于直接添加
  router.push({ path: '/search', query: { q: item.title || '', tmdbId: item.tmdbMovieId } });
}

async function load() {
  loading.value = true;
  posterFailed.value = false;
  try {
    detail.value = await api.movieCollections.detail(route.params.id);
  } catch (error) {
    ElMessage.error(error.message);
    detail.value = null;
  } finally {
    loading.value = false;
  }
}

async function refreshOne() {
  refreshing.value = true;
  try {
    detail.value = await api.movieCollections.refreshOne(route.params.id);
    ElMessage.success('已从 TMDB 刷新合集成员');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    refreshing.value = false;
  }
}

onMounted(load);
watch(() => route.params.id, load);
</script>

<style scoped>
.progress-wrap {
  margin-top: 14px;
  display: flex;
  align-items: center;
  gap: 10px;
}
.progress-bar {
  flex: 1;
  max-width: 320px;
  height: 6px;
  border-radius: 3px;
  background: var(--ph-border);
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: var(--ph-accent);
  border-radius: 3px;
  transition: width 0.3s ease;
}
.link-chip {
  text-decoration: none;
  color: var(--ph-accent);
}
.member-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
}
.member-card {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  background: var(--ph-panel);
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.member-card:hover {
  transform: translateY(-2px);
  border-color: var(--ph-accent);
}
.member-card.missing {
  border-style: dashed;
}
.member-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  background: var(--ph-panel-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.member-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.member-cover-fallback {
  font-size: 18px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.member-badge {
  position: absolute;
  top: 6px;
  left: 6px;
  font-size: 10.5px;
  border-radius: 5px;
  padding: 1px 6px;
  color: #fff;
}
.member-badge.ok {
  background: var(--ph-success, #2e7d32);
}
.member-badge.miss {
  background: var(--ph-danger);
}
.member-meta {
  padding: 8px 10px 10px;
}
.member-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.member-sub {
  font-size: 11px;
  color: var(--ph-text-3);
  margin-top: 3px;
}
</style>
