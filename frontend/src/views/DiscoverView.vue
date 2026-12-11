<template>
  <div class="detail-page">
    <div v-if="loading" class="ph-card pad" style="margin: 18px 22px">
      <el-skeleton :rows="10" animated />
    </div>

    <template v-else-if="detail">
      <!-- 沉浸式头部：与影视详情保持一致 -->
      <section class="hero" :class="{ 'no-backdrop': !detail.backdropUrl }">
        <div v-if="detail.backdropUrl" class="hero-bg" :style="{ backgroundImage: `url(${detail.backdropUrl})` }" />
        <div class="hero-mask" />

        <div class="hero-top">
          <el-button text size="small" @click="$router.back()">
            <el-icon><Back /></el-icon>
            <span>返回</span>
          </el-button>
        </div>

        <div class="hero-inner">
          <div class="hero-poster">
            <img v-if="detail.posterUrl && !posterFailed" :src="detail.posterUrl" :alt="detail.title" @error="posterFailed = true" />
            <div v-else class="poster-fallback">{{ initials }}</div>
          </div>

          <div class="hero-main">
            <div class="hero-tags">
              <span class="hero-chip solid">{{ detail.type === 'movie' ? '电影' : '剧集' }}</span>
              <span v-if="detail.local" class="hero-chip ok">已入库</span>
              <span v-else class="hero-chip warn">未入库</span>
              <span v-if="detail.type !== 'movie' && detail.local?.missingEpisodeCount" class="hero-chip danger">
                缺 {{ detail.local.missingEpisodeCount }} 集
              </span>
              <span v-if="detail.status" class="hero-chip">{{ statusLabel }}</span>
            </div>

            <h1 class="hero-title">
              {{ detail.title }}
              <span v-if="detail.year" class="hero-year">({{ detail.year }})</span>
            </h1>
            <div v-if="detail.originalTitle && detail.originalTitle !== detail.title" class="hero-original">
              {{ detail.originalTitle }}
            </div>

            <div class="hero-meta">
              <span v-if="runtimeText">{{ runtimeText }}</span>
              <span v-for="genre in detail.genres || []" :key="genre" class="dot-item">{{ genre }}</span>
              <span v-if="detail.rating" class="rating">★ {{ detail.rating.toFixed(1) }}</span>
              <span v-if="detail.voteCount" class="ph-muted" style="font-size: 12px">({{ detail.voteCount }} 人评分)</span>
            </div>

            <p v-if="detail.tagline" class="hero-tagline">{{ detail.tagline }}</p>

            <div class="hero-actions">
              <!-- 与影视库详情同一口径：fileCount > 0 才算在库；0 文件仍给出添加入库 -->
              <template v-if="!inLibrary">
                <el-button type="primary" size="large" :loading="previewing" @click="openIngest">
                  <el-icon><Plus /></el-icon>
                  <span>添加入库</span>
                </el-button>
                <el-button size="large" @click="goOnline">
                  <el-icon><Search /></el-icon>
                  <span>搜索资源</span>
                </el-button>
              </template>
              <template v-else>
                <el-button type="primary" size="large" @click="$router.push(`/media/${detail.local.mediaItemId}`)">
                  <el-icon><Files /></el-icon>
                  <span>查看本地条目</span>
                </el-button>
                <el-button size="large" @click="goOnline">
                  <el-icon><Search /></el-icon>
                  <span>搜索资源</span>
                </el-button>
                <span class="ph-muted" style="font-size: 12px; align-self: center">
                  本地已有 {{ detail.local.fileCount }} 个文件
                </span>
              </template>
            </div>

            <div v-if="activeTask" class="task-progress">
              <div class="ph-row" style="gap: 8px; align-items: center">
                <TaskStatusTag :status="activeTask.status" />
                <span class="ph-muted" style="font-size: 12px">{{ activeTask.currentStep || '排队中' }}</span>
                <span class="ph-spacer" />
                <router-link to="/tasks" class="link">任务中心</router-link>
              </div>
              <el-progress :percentage="Math.round(activeTask.progress || 0)" :stroke-width="6" style="margin-top: 8px" />
              <div v-if="activeTask.error" class="danger-text" style="font-size: 12px; margin-top: 6px">{{ activeTask.error }}</div>
              <div v-if="taskSummary" class="ph-muted" style="font-size: 12px; margin-top: 6px">{{ taskSummary }}</div>
            </div>
          </div>
        </div>
      </section>

      <div class="body-grid">
        <section class="main-col">
          <div class="section-title">简介</div>
          <p v-if="detail.overview" class="overview-text">{{ detail.overview }}</p>
          <p v-else class="ph-muted">TMDB 没有提供简介。</p>

          <div class="flow-card">
            <div class="section-title" style="margin-bottom: 8px">添加入库流程</div>
            <ol>
              <li>用条目名搜索资源，自动筛选（只夸克 / 分辨率下限 / 年份校验 / 整包规则）</li>
              <li>转存到临时目录 <code>/PanHub/_inbox</code></li>
              <li>整理重命名：电影 → <code>标题 (年份).ext</code>；剧集 → <code>Season 01/标题 - S01E01.ext</code></li>
              <li>移动到正式目录并通知媒体服务器扫描</li>
            </ol>
          </div>
        </section>

        <aside class="side-col">
          <div class="info-card">
            <div class="info-row">
              <span class="info-label">TMDB ID</span>
              <span class="info-value">
                <a :href="tmdbUrl" target="_blank" rel="noopener noreferrer" class="link">{{ detail.tmdbId }}</a>
              </span>
            </div>
            <div v-if="detail.originalTitle" class="info-row">
              <span class="info-label">原始标题</span>
              <span class="info-value">{{ detail.originalTitle }}</span>
            </div>
            <div v-if="detail.year" class="info-row">
              <span class="info-label">年份</span>
              <span class="info-value">{{ detail.year }}</span>
            </div>
            <div v-if="detail.type === 'series' && detail.seasons" class="info-row">
              <span class="info-label">季 / 集</span>
              <span class="info-value">{{ detail.seasons }} 季 / {{ detail.episodes || '—' }} 集</span>
            </div>
            <div v-if="detail.genres?.length" class="info-row">
              <span class="info-label">类型</span>
              <span class="info-value">{{ detail.genres.join(' / ') }}</span>
            </div>
          </div>
        </aside>
      </div>
    </template>

    <EmptyState v-else title="影视不存在" description="TMDB 上找不到该条目，或 TMDB 未配置。" style="margin: 18px 22px" />

    <el-dialog v-model="ingestDialog" title="添加入库" width="min(600px, 94vw)">
      <div class="ingest-body">
        <div class="section-label">1. 选择网盘</div>
        <div class="provider-list">
          <div
            v-for="item in providers"
            :key="item.value"
            class="provider-item"
            :class="{ active: form.provider === item.value, disabled: !item.capabilities.transfer }"
            @click="selectProvider(item)"
          >
            <div class="provider-main">
              <span class="provider-name">{{ item.label }}</span>
              <span class="ph-chip" :class="item.capabilities.transfer ? 'success' : ''">
                {{ item.capabilities.transfer ? '支持转存' : '接口未接入' }}
              </span>
            </div>
            <div class="provider-hint">{{ item.capabilities.transfer ? item.note : '无法选择：该网盘文件接口尚未接入' }}</div>
          </div>
        </div>

        <div class="section-label" style="margin-top: 14px">2. 自动筛选结果</div>
        <div v-if="previewing" class="ph-muted" style="font-size: 12.5px">正在搜索并筛选资源…</div>
        <template v-else-if="preview">
          <div v-if="preview.best" class="picked-card">
            <div class="picked-title">{{ preview.best.title }}</div>
            <div class="ph-row wrap" style="gap: 6px; margin-top: 6px">
              <span v-if="preview.best.resolution" class="ph-chip accent">{{ preview.best.resolution }}</span>
              <span v-if="preview.best.codec" class="ph-chip">{{ preview.best.codec }}</span>
              <span v-if="preview.best.isSeasonPack" class="ph-chip">整季包</span>
              <span v-if="preview.best.sizeBytes" class="ph-chip">{{ formatBytes(preview.best.sizeBytes) }}</span>
              <span class="ph-chip">匹配度 {{ Math.round((preview.best.score || 0) * 100) }}</span>
            </div>
            <div class="ph-muted" style="font-size: 11.5px; margin-top: 8px">
              共搜索到 {{ preview.searched }} 条，可用候选 {{ preview.candidates }} 条
            </div>
          </div>
          <div v-else class="pick-failed">
            <el-icon><Warning /></el-icon>
            <div>
              <b>{{ preview.reason || '没有可用资源' }}</b>
              <p>为避免拼错集号或下到错版本，PanHub 不会自动选择低质量或零散资源。可以换一部更热门的条目，或稍后重试。</p>
            </div>
          </div>
        </template>

        <div class="flow-note">
          <div class="section-label">执行流程</div>
          <ol>
            <li>转存到临时目录 <code>{{ preview?.settings?.tempRoot || '/PanHub/_inbox' }}</code></li>
            <li>整理重命名：电影 → <code>标题 (年份).ext</code>；剧集 → <code>Season 01/标题 - S01E01.ext</code></li>
            <li>移动到正式目录 <code>{{ preview?.settings?.targetRoot || '/PanHub' }}</code></li>
            <li>通知媒体服务器扫描；入库结果以媒体库同步为准</li>
          </ol>
        </div>
      </div>
      <template #footer>
        <el-button @click="ingestDialog = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="!preview?.best || !form.provider"
          :loading="submitting"
          @click="confirmIngest"
        >开始添加</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Back, Files, Plus, Search, Warning } from '@element-plus/icons-vue';
import EmptyState from '../components/EmptyState.vue';
import TaskStatusTag from '../components/TaskStatusTag.vue';
import { api } from '../api/index.js';
import { formatBytes } from '../utils/format.js';

const route = useRoute();
const router = useRouter();
const loading = ref(true);
const detail = ref(null);
const posterFailed = ref(false);

const providers = ref([]);
const ingestDialog = ref(false);
const previewing = ref(false);
const preview = ref(null);
const submitting = ref(false);
const form = reactive({ provider: 'quark' });

const activeTask = ref(null);
let pollTimer = null;

const initials = computed(() => String(detail.value?.title || '?').replace(/\s+/g, '').slice(0, 4));

// 与影视库详情（MediaDetailView）同一口径：本地有条目且确有文件才算在库
const inLibrary = computed(
  () => Boolean(detail.value?.local) && Number(detail.value?.local?.fileCount || 0) > 0,
);

const runtimeText = computed(() => {
  const minutes = Number(detail.value?.runtime || 0);
  if (!minutes) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const base = h ? `${h} 小时${m ? ` ${m} 分钟` : ''}` : `${m} 分钟`;
  return detail.value?.type === 'series' ? `单集 ${base}` : base;
});

const tmdbUrl = computed(() => {
  const type = detail.value?.type === 'series' ? 'tv' : 'movie';
  return `https://www.themoviedb.org/${type}/${detail.value?.tmdbId || ''}`;
});

const STATUS_LABELS = {
  Released: '已上映',
  'Returning Series': '连载中',
  Ended: '已完结',
  Canceled: '已砍',
  'In Production': '制作中',
  Planned: '已计划',
  PostProduction: '后期制作',
  Rumored: '传闻中',
  Pilot: '试播集',
};
const statusLabel = computed(() => STATUS_LABELS[detail.value?.status] || detail.value?.status || '');

function goOnline() {
  router.push({ path: '/online', query: { q: detail.value?.title || '' } });
}

const taskSummary = computed(() => {
  const result = activeTask.value?.result;
  if (!result) return '';
  if (result.status === 'skipped') return `已跳过：${result.reason || '没有可用资源'}`;
  if (result.status === 'completed') {
    return `已整理 ${result.moved || 0} 个文件到 ${result.targetPath || ''}${result.skipped ? `（跳过 ${result.skipped} 个）` : ''}`;
  }
  return '';
});

async function load() {
  loading.value = true;
  posterFailed.value = false;
  try {
    detail.value = await api.resources.tmdbTitle({
      tmdbId: route.params.tmdbId,
      type: route.params.type === 'series' ? 'series' : 'movie',
    });
  } catch (error) {
    ElMessage.error(error.message);
    detail.value = null;
  } finally {
    loading.value = false;
  }
}

async function loadProviders() {
  try {
    providers.value = (await api.cloud.providers()) || [];
    const transferable = providers.value.find((item) => item.capabilities.transfer);
    if (transferable) form.provider = transferable.value;
  } catch {
    providers.value = [];
  }
}

function selectProvider(item) {
  if (!item.capabilities.transfer) {
    ElMessage.info(`${item.label} 的文件接口尚未接入，无法用于添加`);
    return;
  }
  form.provider = item.value;
}

async function openIngest() {
  ingestDialog.value = true;
  preview.value = null;
  previewing.value = true;
  try {
    preview.value = await api.ingest.preview({
      tmdbId: detail.value.tmdbId,
      type: detail.value.type,
    });
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    previewing.value = false;
  }
}

async function confirmIngest() {
  submitting.value = true;
  try {
    const result = await api.ingest.run({
      tmdbId: detail.value.tmdbId,
      type: detail.value.type,
      provider: form.provider,
    });
    ingestDialog.value = false;
    ElMessage.success(result.deduplicated ? '已有添加任务在排队' : '已开始添加，可在下方查看进度');
    if (result.task?.id) startPolling(result.task.id);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    submitting.value = false;
  }
}

function startPolling(taskId) {
  stopPolling();
  const tick = async () => {
    try {
      activeTask.value = await api.tasks.detail(taskId);
      if (['completed', 'failed', 'cancelled'].includes(activeTask.value?.status)) {
        stopPolling();
        if (activeTask.value.status === 'completed') {
          ElMessage.success('添加任务完成，媒体库扫描已通知');
          setTimeout(load, 1500);
        }
      }
    } catch {
      stopPolling();
    }
  };
  tick();
  pollTimer = setInterval(tick, 2500);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

onMounted(async () => {
  await Promise.all([load(), loadProviders()]);
});

watch(() => [route.params.tmdbId, route.params.type], () => {
  activeTask.value = null;
  stopPolling();
  load();
});

onBeforeUnmount(stopPolling);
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
.hero-chip.warn {
  background: var(--ph-warn-soft);
  color: var(--ph-warn);
  border-color: transparent;
}
.hero-chip.danger {
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
  border-color: transparent;
}
.hero-title {
  font-size: 34px;
  font-weight: 800;
  line-height: 1.2;
  margin: 0 0 4px;
  letter-spacing: -0.5px;
}
.hero-year {
  font-weight: 400;
  color: var(--ph-text-3);
  font-size: 24px;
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
.hero-meta .dot-item + .dot-item::before,
.hero-meta > span + .dot-item::before {
  content: '·';
  margin-right: 10px;
  color: var(--ph-text-3);
}
.hero-meta .rating {
  color: var(--ph-warn);
  font-weight: 600;
}
.hero-tagline {
  font-size: 15px;
  font-weight: 500;
  color: var(--ph-text);
  margin: 0 0 16px;
  opacity: 0.86;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.body-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 22px;
  padding: 22px;
}
.section-title {
  font-size: 14px;
  font-weight: 700;
  margin-bottom: 10px;
  padding-left: 9px;
  border-left: 3px solid var(--ph-accent);
}
.overview-text {
  font-size: 13px;
  line-height: 1.9;
  color: var(--ph-text-2);
  margin: 0 0 18px;
  max-width: 820px;
}
.flow-card {
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel-2);
  padding: 14px 16px;
}
.flow-card ol {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  line-height: 1.9;
  color: var(--ph-text-2);
}
.flow-card code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-3);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
}
.info-card {
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel);
  overflow: hidden;
}
.info-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  font-size: 12.5px;
  border-bottom: 1px solid var(--ph-border);
}
.info-row:last-child {
  border-bottom: none;
}
.info-label {
  color: var(--ph-text-3);
  flex: 0 0 auto;
}
.info-value {
  text-align: right;
  color: var(--ph-text);
  font-weight: 600;
  word-break: break-word;
}
.task-progress {
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.7);
  max-width: 560px;
}
:global(html.dark) .task-progress {
  background: rgba(28, 33, 45, 0.7);
}
.link {
  color: var(--ph-accent);
  text-decoration: none;
}
.danger-text {
  color: var(--ph-danger);
}
@media (max-width: 900px) {
  .body-grid {
    grid-template-columns: minmax(0, 1fr);
  }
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
.ingest-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ph-text-2);
  margin-bottom: 6px;
}
.provider-list {
  display: grid;
  gap: 8px;
}
.provider-item {
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  padding: 9px 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.provider-item:hover {
  border-color: var(--ph-accent);
}
.provider-item.active {
  border-color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.provider-item.disabled {
  opacity: 0.6;
  cursor: not-allowed;
  border-style: dashed;
}
.provider-main {
  display: flex;
  align-items: center;
  gap: 8px;
}
.provider-name {
  font-size: 13px;
  font-weight: 600;
}
.provider-hint {
  font-size: 11.5px;
  color: var(--ph-text-3);
  margin-top: 3px;
  line-height: 1.6;
}
.picked-card {
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  padding: 10px 12px;
  background: var(--ph-panel-2);
}
.picked-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.6;
  word-break: break-all;
}
.pick-failed {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ph-warn);
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-warn);
  border-radius: 9px;
  padding: 10px 12px;
}
.pick-failed p {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--ph-text-3);
}
.flow-note {
  margin-top: 6px;
}
.flow-note ol {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.9;
  color: var(--ph-text-2);
}
.flow-note code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-2);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
}
@media (max-width: 640px) {
  .detail-head {
    flex-direction: column;
  }
  .detail-poster {
    width: 140px;
  }
}
</style>
