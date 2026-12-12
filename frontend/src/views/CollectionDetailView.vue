<template>
  <div class="detail-page">
    <div v-if="loading" class="ph-card pad" style="margin: 18px 22px">
      <el-skeleton :rows="10" animated />
    </div>

    <template v-else-if="detail">
      <!-- 沉浸式头部：与影视详情保持一致 -->
      <section class="hero" :class="{ 'no-backdrop': !collection.backdropUrl }">
        <div v-if="collection.backdropUrl" class="hero-bg" :style="{ backgroundImage: `url(${collection.backdropUrl})` }" />
        <div class="hero-mask" />

        <div class="hero-top">
          <el-button text size="small" @click="goBack">
            <el-icon><Back /></el-icon>
            <span>返回合集</span>
          </el-button>
        </div>

        <div class="hero-inner">
          <div class="hero-poster">
            <img v-if="collection.posterUrl && !posterFailed" :src="collection.posterUrl" :alt="collection.name" @error="posterFailed = true" />
            <div v-else class="poster-fallback">{{ initials }}</div>
          </div>

          <div class="hero-main">
            <div class="hero-tags">
              <span class="hero-chip solid">电影合集</span>
              <span class="hero-chip">{{ items.length }} 部</span>
              <span class="hero-chip ok">已入库 {{ ownedCount }}</span>
              <span v-if="missingCount" class="hero-chip danger">缺 {{ missingCount }} 部</span>
              <a
                class="hero-chip link-chip"
                :href="`https://www.themoviedb.org/collection/${collection.tmdbCollectionId}`"
                target="_blank"
                rel="noopener"
              >TMDB {{ collection.tmdbCollectionId }}</a>
            </div>

            <h1 class="hero-title">{{ collection.name }}</h1>
            <div v-if="collection.originalName && collection.originalName !== collection.name" class="hero-original">
              {{ collection.originalName }}
            </div>

            <div class="hero-meta">
              <span>收集进度 {{ completeness }}%</span>
              <span class="dot-item">{{ ownedCount }} / {{ dueCount }} 部已入库</span>
              <span v-if="upcomingCount" class="dot-item">{{ upcomingCount }} 部未上映（不计缺失）</span>
              <span v-if="collection.itemCount" class="dot-item">TMDB 收录 {{ collection.itemCount }} 部</span>
            </div>

            <p v-if="collection.overview" class="hero-tagline overview-text">{{ collection.overview }}</p>

            <div class="hero-actions">
              <el-button
                v-if="missingCount"
                type="primary"
                plain
                size="large"
                :loading="ingesting"
                @click="ingestMissing"
              >
                <el-icon><Plus /></el-icon>
                <span>一键补齐已上映电影</span>
              </el-button>
              <el-button type="primary" size="large" :loading="refreshing" @click="refreshOne">
                <el-icon><Refresh /></el-icon>
                <span>从 TMDB 刷新成员</span>
              </el-button>
              <a
                class="tmdb-link"
                :href="`https://www.themoviedb.org/collection/${collection.tmdbCollectionId}`"
                target="_blank"
                rel="noopener"
              >
                <el-button size="large">
                  <el-icon><Link /></el-icon>
                  <span>TMDB 页面</span>
                </el-button>
              </a>
            </div>

            <div class="progress-wrap">
              <div class="progress-bar">
                <div class="progress-fill" :style="{ width: `${completeness}%` }" />
              </div>
              <span class="ph-muted" style="font-size: 12px">{{ completeness }}%</span>
            </div>
          </div>
        </div>
      </section>

      <div class="body-grid">
        <section class="main-col">
          <div class="section-head">
            <div class="section-title">合集成员</div>
            <el-radio-group v-model="filter" size="small">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="missing">缺失</el-radio-button>
              <el-radio-button value="owned">已入库</el-radio-button>
            </el-radio-group>
          </div>
          <div v-if="!items.length" class="ph-muted empty-hint">
            该合集还没有成员数据。点「从 TMDB 刷新成员」拉取完整成员列表。
          </div>
          <div v-else-if="!visibleItems.length" class="ph-muted empty-hint">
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
                <div class="member-cover-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
                <img
                  v-if="item.posterUrl"
                  :src="item.posterUrl"
                  :alt="item.title"
                  loading="lazy"
                  @error="$event.target.style.display = 'none'"
                />
                <span class="member-badge" :class="item.owned ? 'ok' : (item.released ? 'miss' : 'upcoming')">
                  {{ item.owned ? '已入库' : (item.released ? '缺失' : '未上映') }}
                </span>
              </div>
              <div class="member-meta">
                <div class="member-title" :title="item.title">{{ item.title || '未命名' }}</div>
                <div class="member-sub">{{ item.year || '年份未知' }}</div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </template>

    <EmptyState v-else title="合集不存在" description="找不到该合集，可能已被删除。" style="margin: 18px 22px" />
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Back, Link, Plus, Refresh } from '@element-plus/icons-vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';

const route = useRoute();
const router = useRouter();
const loading = ref(true);
const refreshing = ref(false);
const ingesting = ref(false);
const detail = ref(null);
const posterFailed = ref(false);
const filter = ref('all');

const collection = computed(() => detail.value?.collection || { name: '' });
const items = computed(() => detail.value?.items || []);
const ownedCount = computed(() => items.value.filter((item) => item.owned).length);
// 未上映（released=false）不计缺失，与后端统计口径一致
const missingCount = computed(() => items.value.filter((item) => !item.owned && item.released !== false).length);
const upcomingCount = computed(() => items.value.filter((item) => !item.owned && item.released === false).length);
// 应入库总数只算已上映（未上映不计缺失）
const dueCount = computed(() => items.value.filter((item) => item.owned || item.released !== false).length);
const completeness = computed(() => {
  if (!dueCount.value) return 0;
  return Math.round((ownedCount.value / dueCount.value) * 100);
});
const initials = computed(() => String(collection.value.name || '?').replace(/\s+/g, '').slice(0, 4));
const visibleItems = computed(() => {
  if (filter.value === 'missing') return items.value.filter((item) => !item.owned && item.released !== false);
  if (filter.value === 'owned') return items.value.filter((item) => item.owned);
  return items.value;
});

function goBack() {
  router.push('/media?type=collection');
}

function openItem(item) {
  if (item.mediaItemId) {
    router.push(`/media/${item.mediaItemId}`);
    return;
  }
  // 缺失影片：带上 TMDB ID 直达在线详情，便于直接添加入库
  if (item.tmdbMovieId) {
    router.push(`/media/tmdb/movie/${item.tmdbMovieId}`);
    return;
  }
  router.push({ path: '/online', query: { q: item.title || '' } });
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

async function ingestMissing() {
  if (!missingCount.value) {
    ElMessage.info('没有已上映的缺失电影');
    return;
  }
  ingesting.value = true;
  try {
    const result = await api.movieCollections.ingestMissing(route.params.id);
    const skippedNote = result.skipped ? `，跳过 ${result.skipped} 部（可能已有添加任务或无 TMDB ID）` : '';
    ElMessage.success(`已创建 ${result.created} 个添加任务${skippedNote}，可在任务中心查看`);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    ingesting.value = false;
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
.detail-page {
  margin: -18px -22px 0;
}
.hero {
  position: relative;
  min-height: 400px;
  padding: 14px 22px 22px;
  overflow: hidden;
  border-radius: 0 0 18px 18px;
}
.hero.no-backdrop {
  background: var(--ph-panel-2);
}
.hero-bg {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center 22%;
  transform: scale(1.04);
  filter: blur(1px) saturate(1.05);
}
.hero-mask {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.62) 0%, rgba(255, 255, 255, 0.86) 46%, var(--ph-bg) 100%);
}
:global(html.dark) .hero-mask {
  background: linear-gradient(180deg, rgba(8, 11, 18, 0.5) 0%, rgba(10, 13, 20, 0.86) 46%, var(--ph-bg) 100%);
}
.hero-top {
  position: relative;
  margin-bottom: 6px;
}
.hero-inner {
  position: relative;
  display: flex;
  gap: 24px;
  align-items: flex-end;
  max-width: 1500px;
}
.hero-poster {
  position: relative;
  width: 196px;
  flex: 0 0 auto;
  aspect-ratio: 2 / 3;
  border-radius: 12px;
  overflow: hidden;
  background: var(--ph-panel-3);
  box-shadow: 0 10px 30px rgba(16, 22, 36, 0.22);
}
.hero-poster img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.poster-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.hero-main {
  flex: 1;
  min-width: 0;
  padding-bottom: 4px;
}
.hero-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.hero-chip {
  font-size: 11px;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  color: var(--ph-text-2);
  border: 1px solid var(--ph-border);
  backdrop-filter: blur(6px);
}
:global(html.dark) .hero-chip {
  background: rgba(28, 33, 45, 0.8);
}
.hero-chip.solid {
  background: var(--ph-accent);
  color: #fff;
  border-color: transparent;
}
.hero-chip.ok {
  background: var(--ph-success-soft);
  color: var(--ph-success);
  border-color: transparent;
}
.hero-chip.danger {
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
  border-color: transparent;
}
.link-chip {
  text-decoration: none;
  color: var(--ph-accent);
}
.hero-title {
  font-size: 34px;
  font-weight: 800;
  line-height: 1.2;
  margin: 0 0 4px;
  letter-spacing: -0.5px;
}
.hero-original {
  font-size: 13.5px;
  color: var(--ph-text-3);
  margin-bottom: 8px;
}
.hero-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--ph-text-2);
  margin-bottom: 10px;
}
.hero-meta .dot-item::before {
  content: '·';
  margin-right: 10px;
  color: var(--ph-text-3);
}
.hero-tagline {
  font-size: 13px;
  line-height: 1.85;
  color: var(--ph-text);
  margin: 0 0 16px;
  opacity: 0.86;
  max-width: 820px;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.tmdb-link {
  text-decoration: none;
}
.progress-wrap {
  margin-top: 16px;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 420px;
}
.progress-bar {
  flex: 1;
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
.body-grid {
  padding: 22px;
}
.section-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.section-title {
  font-size: 14px;
  font-weight: 700;
  padding-left: 9px;
  border-left: 3px solid var(--ph-accent);
  margin-right: auto;
}
.empty-hint {
  font-size: 12.5px;
  padding: 8px 0;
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
.member-badge.upcoming {
  background: var(--ph-text-3);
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
@media (max-width: 640px) {
  .hero-inner {
    flex-direction: column;
    align-items: flex-start;
  }
  .hero-poster {
    width: 140px;
  }
  .hero-title {
    font-size: 26px;
  }
}
</style>
