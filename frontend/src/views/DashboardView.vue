<template>
  <div>
    <PageHeader title="系统概览" description="所有数据来自已同步的媒体库，没有同步就没有数据。">
      <template #actions>
        <el-button type="danger" plain :loading="resetBusy" @click="confirmReset">
          <el-icon><Delete /></el-icon>
          <span>临时清空数据</span>
        </el-button>
        <el-button type="primary" @click="openLibraries">
          <el-icon><Monitor /></el-icon>
          <span>管理媒体服务器</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-grid cols-3">
      <StatCard
        label="电影"
        :value="data.media.movies"
        foot="已同步的电影条目"
        :icon="Film"
        :loading="loading"
        format
        to="/media?type=movie"
      >
        <template #delta>已同步</template>
      </StatCard>
      <StatCard
        label="电视剧"
        :value="data.media.series"
        :foot="`${data.media.episodes} 集`"
        :icon="VideoCamera"
        tone="success"
        :loading="loading"
        format
        to="/media?type=series"
      >
        <template #delta>{{ data.media.seasons }} 季</template>
      </StatCard>
      <StatCard
        label="媒体服务器"
        :value="data.servers.total"
        :foot="serverFoot"
        :icon="Monitor"
        tone="success"
        :loading="loading"
        to="/libraries"
      >
        <template v-if="data.servers.total" #delta>{{ data.servers.online }} 在线</template>
      </StatCard>
    </div>

    <section class="ph-card" style="margin-top: 18px">
      <div class="ph-card-head">
        <span class="ph-card-title">
          <el-icon><Cloudy /></el-icon>
          网盘与存储
        </span>
        <div class="ph-row" style="gap: 8px">
          <span v-if="data.cloudAccounts.length" class="ph-muted" style="font-size: 14px">
            共 {{ data.cloudAccounts.length }} 个账号
          </span>
          <span class="ph-chip accent link-chip" @click="$router.push('/cloud')">管理网盘</span>
        </div>
      </div>
      <div class="ph-card-body">
        <div class="cloud-storage-row">
          <div class="cloud-storage-accounts">
            <div v-if="loading" class="ph-muted">加载中…</div>
            <div v-else-if="data.cloudAccounts.length" class="cloud-grid">
              <div
                v-for="account in data.cloudAccounts"
                :key="account.id"
                class="cloud-card"
                @click="openBrowser(account)"
              >
                <div class="cloud-head">
                  <span
                    class="cloud-icon"
                    :style="{ color: providerIcon(account.provider).color, background: providerIcon(account.provider).bg }"
                  >{{ providerIcon(account.provider).mark }}</span>
                  <div class="cloud-ident">
                    <div class="cloud-name" :title="account.name">{{ account.name }}</div>
                    <div class="cloud-sub">{{ providerLabel(account.provider) }}</div>
                  </div>
                  <span class="cloud-status" :class="account.status">{{ statusText(account.status) }}</span>
                </div>
                <template v-if="account.quotaTotal">
                  <el-progress
                    :percentage="quotaPercent(account)"
                    :stroke-width="7"
                    :show-text="false"
                    :status="quotaPercent(account) >= 90 ? 'exception' : ''"
                  />
                  <div class="cloud-quota">
                    <span>已用 {{ formatBytes(account.quotaUsed || 0) }}</span>
                    <span>共 {{ formatBytes(account.quotaTotal) }} · {{ quotaPercent(account) }}%</span>
                  </div>
                </template>
                <div v-else class="cloud-noquota">容量未获取 · 到网盘管理刷新</div>
                <div class="cloud-browse-hint">
                  <el-icon><FolderOpened /></el-icon>
                  点击浏览文件
                </div>
              </div>
            </div>
            <EmptyState
              v-else
              :icon="Cloudy"
              title="还没有添加网盘"
              description="添加夸克等网盘账号后，这里会显示账号名称与容量使用情况。"
            >
              <template #actions>
                <el-button type="primary" @click="$router.push('/cloud')">去添加网盘</el-button>
              </template>
            </EmptyState>
          </div>
          <div class="cloud-storage-overview">
            <div class="storage-ring-row">
              <svg class="storage-ring" viewBox="0 0 86 86" aria-hidden="true">
                <circle cx="43" cy="43" r="34" fill="none" :stroke="'var(--ph-panel-3)'" stroke-width="9" />
                <circle
                  cx="43" cy="43" r="34" fill="none" :stroke="'var(--ph-accent)'" stroke-width="9"
                  stroke-linecap="round" :stroke-dasharray="RING_CIRC" :stroke-dashoffset="ringOffset"
                  transform="rotate(-90 43 43)"
                />
                <text x="43" y="48" text-anchor="middle" font-size="18" font-weight="700" :fill="'var(--ph-text)'">{{ storagePercent }}%</text>
              </svg>
              <div class="storage-ring-info">
                <b>共 {{ formatBytes(storageTotal) }}</b>
                <span>已用 {{ formatBytes(storageUsed) }}</span>
                <span>{{ data.cloudAccounts.length }} 个账号合计</span>
              </div>
            </div>
            <div class="storage-meta">
              <div class="meta-line"><span>电影条目</span><b>{{ data.media.movies }}</b></div>
              <div class="meta-line"><span>电视剧 / 集</span><b>{{ data.media.series }} / {{ data.media.episodes }}</b></div>
              <div class="meta-line"><span>缺失待补全</span><b :style="data.missing.total ? 'color: var(--ph-danger)' : ''">{{ missingValue }}</b></div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="ph-card" style="margin-top: 18px">
      <div class="ph-card-head">
        <span class="ph-card-title">
          <el-icon><Refresh /></el-icon>
          正在追更的剧集
        </span>
        <div class="ph-row" style="gap: 8px">
          <span v-if="data.follow.active.length" class="ph-chip accent">
            {{ data.follow.active.length }} 个补集任务进行中
          </span>
          <span class="ph-chip accent link-chip" @click="$router.push('/follow')">管理自动追更</span>
        </div>
      </div>
      <div class="ph-card-body">
        <div v-if="loading" class="ph-muted">加载中…</div>
        <div v-else-if="data.follow.watching.length" class="dash-poster-grid">
          <div v-for="item in data.follow.watching" :key="item.rule_id" class="watch-card">
            <MediaPoster :item="posterOfWatch(item)" hide-sub @click="openMediaDetail(item.media_item_id)" />
            <div class="watch-card-meta">
              <span v-if="!item.enabled" class="watch-state paused">已暂停</span>
              <span v-else-if="item.missing_episode_count" class="watch-state danger">缺 {{ item.missing_episode_count }} 集</span>
              <span v-else-if="item.last_status" class="watch-state" :class="statusTone(item.last_status)">
                {{ statusLabel(item.last_status) }}
              </span>
              <span v-else-if="isOngoingItem(item)" class="watch-state accent">追更中</span>
              <span v-else class="watch-state success">已完整</span>
              <span class="watch-card-progress">{{ item.available_aired_episode_count || 0 }} / {{ item.aired_episode_count || 0 }} 集</span>
            </div>
          </div>
        </div>
        <EmptyState
          v-else
          :icon="Refresh"
          title="还没有追更规则"
          description="到「自动追更」为正在更新的剧集建立规则，PanHub 会定期检查缺失集并自动补集。"
        >
          <template #actions>
            <el-button type="primary" @click="$router.push('/follow')">管理自动追更</el-button>
          </template>
        </EmptyState>
      </div>
    </section>

    <section class="ph-card" style="margin-top: 18px">
      <div class="ph-card-head">
        <span class="ph-card-title">
          <el-icon><Download /></el-icon>
          正在下载
        </span>
        <div class="ph-row" style="gap: 8px">
          <span v-if="data.downloads.total" class="ph-chip accent">{{ data.downloads.total }} 个任务进行中</span>
          <span class="ph-chip accent link-chip" @click="$router.push('/downloads')">打开下载管理</span>
        </div>
      </div>
      <div class="ph-card-body">
        <div v-if="loading" class="ph-muted">加载中…</div>
        <div v-else-if="data.downloads.active.length" class="dash-poster-grid">
          <div v-for="group in data.downloads.active" :key="group.key" class="watch-card">
            <MediaPoster :item="posterOfDownload(group)" hide-sub @click="openDownload(group)" />
            <div class="download-card-meta">
              <div class="download-card-progress"><i :style="{ width: `${downloadPercent(group)}%` }" /></div>
              <div class="download-card-line">
                <span class="download-card-status" :class="group.status">{{ downloadStatusText(group.status) }}</span>
                <span class="download-card-count" :title="`${group.downloadedFiles ?? 0} / ${group.totalFiles ?? 0} 个文件`">{{ group.downloadedFiles ?? 0 }}/{{ group.totalFiles ?? 0 }}</span>
                <span v-if="group.status === 'running'" class="run-speed">{{ speedText(group.speedBps) }}</span>
              </div>
            </div>
          </div>
        </div>
        <EmptyState
          v-else
          :icon="Download"
          title="暂无正在下载的任务"
          description="在影视详情的添加入库弹窗中勾选「下载到本地」，下载进度会显示在这里。"
        />
      </div>
    </section>

    <FileBrowserDialog
      v-model="browserVisible"
      :account-id="browserAccount.id"
      :account-name="browserAccount.name"
      :provider-label="providerLabel(browserAccount.provider)"
    />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Cloudy,
  Delete,
  Download,
  Film,
  FolderOpened,
  Monitor,
  Refresh,
  VideoCamera,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaPoster from '../components/MediaPoster.vue';
import FileBrowserDialog from '../components/FileBrowserDialog.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { formatBytes } from '../utils/format.js';
import { openInNewTab } from '../utils/discoverOpen.js';

const router = useRouter();

function openMediaDetail(id) {
  if (id) openInNewTab(router, `/media/${id}`);
}

function posterOfWatch(item) {
  return {
    id: item.media_item_id,
    type: item.type === 'movie' ? 'movie' : 'series',
    title: item.title,
    year: item.year,
    posterUrl: item.poster_url,
    overview: item.overview || '',
    genres: Array.isArray(item.genres) ? item.genres : [],
    seasonCount: item.season_count || 0,
    episodeCount: item.episode_count || 0,
    missingEpisodeCount: item.missing_episode_count || 0,
  };
}

function posterOfDownload(group) {
  return {
    id: group.mediaItemId || group.key,
    type: group.type === 'movie' ? 'movie' : 'series',
    title: group.title || `TMDB ${group.tmdbId}`,
    year: group.year,
    posterUrl: group.posterUrl,
    overview: group.overview || '',
    genres: Array.isArray(group.genres) ? group.genres : [],
    displayStatus: group.status === 'running' ? 'downloading' : undefined,
  };
}

function openDownload(group) {
  if (group.mediaItemId) openMediaDetail(group.mediaItemId);
  else router.push('/downloads');
}

function downloadPercent(group) {
  const total = Number(group.totalFiles) || 0;
  const done = Number(group.downloadedFiles) || 0;
  if (!total) return 0;
  return Math.min(100, Math.round((done / total) * 100));
}

function downloadStatusText(status) {
  return { pending: '等待中', running: '下载中', paused: '已暂停', completed: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消' }[status] || status || '';
}

function speedText(speedBps) {
  const speed = Number(speedBps) || 0;
  if (speed <= 0) return '测速中…';
  return `${formatBytes(speed)}/s`;
}
const loading = ref(true);

// 文件浏览弹框
const browserVisible = ref(false);
const browserAccount = ref({ id: null, name: '', provider: '' });
function openBrowser(account) {
  browserAccount.value = { id: account.id, name: account.nickname || account.name, provider: account.provider };
  browserVisible.value = true;
}

const emptyState = {
  servers: { total: 0, online: 0, offline: 0, unknown: 0, items: [] },
  libraries: { total: 0, items: [] },
  media: { movies: 0, series: 0, episodes: 0, seasons: 0, files: 0, totalSize: 0 },
  tasks: { pending: 0, running: 0, completed: 0, failed: 0 },
  missing: { available: false, total: null, seriesWithMissing: 0, unmatched: 0, lastScannedAt: null, note: '' },
  metadata: { configured: false, refreshDays: 7, matched: 0, total: 0 },
  resource: { saved: 0, favorited: 0 },
  follow: { available: true, active: [], watching: [], ruleCount: 0, enabledRuleCount: 0, note: null },
  downloads: { total: 0, active: [] },
  cloudAccounts: [],
};

const data = reactive(JSON.parse(JSON.stringify(emptyState)));

const missingValue = computed(() => (data.missing.available ? data.missing.total : '—'));
const serverFoot = computed(() => {
  if (!data.servers.total) return '还没有添加媒体服务器';
  const parts = [`${data.servers.online} 个在线`];
  if (data.servers.offline) parts.push(`${data.servers.offline} 个离线`);
  if (data.servers.unknown) parts.push(`${data.servers.unknown} 个未验证`);
  return parts.join(' · ');
});

// 存储概览：按账号真实配额求和，不使用虚构数据
const RING_RADIUS = 34;
const RING_CIRC = (2 * Math.PI * RING_RADIUS).toFixed(1);
const storageUsed = computed(() =>
  data.cloudAccounts.reduce((sum, item) => sum + (Number(item.quotaUsed) || 0), 0)
);
const storageTotal = computed(() =>
  data.cloudAccounts.reduce((sum, item) => sum + (Number(item.quotaTotal) || 0), 0)
);
const storagePercent = computed(() => {
  if (!storageTotal.value) return 0;
  return Math.min(100, Math.round((storageUsed.value / storageTotal.value) * 100));
});
const ringOffset = computed(() =>
  (RING_CIRC * (1 - storagePercent.value / 100)).toFixed(1)
);

const STATUS_TEXT = { completed: '已补全', skipped: '无可用资源', failed: '失败', running: '运行中', pending: '排队中', confirming: '确认中' };
const STATUS_TONE = { completed: 'success', skipped: 'warn', failed: 'danger', running: 'accent', pending: '', confirming: 'accent' };

function statusLabel(status) {
  return STATUS_TEXT[status] || status;
}

function statusTone(status) {
  return STATUS_TONE[status] || '';
}

const PROVIDER_LABELS = { quark: '夸克网盘', uc: 'UC 网盘', 115: '115 网盘', 123: '123 网盘', guangya: '光鸭云盘', tianyi: '天翼云盘' };
const PROVIDER_ICONS = {
  quark: { mark: '夸', color: '#5b6cff', bg: 'rgba(91, 108, 255, 0.14)' },
  uc: { mark: 'UC', color: '#e8622c', bg: 'rgba(232, 98, 44, 0.14)' },
  '115': { mark: '115', color: '#1e9e6a', bg: 'rgba(30, 158, 106, 0.14)' },
  '123': { mark: '123', color: '#0d8ecf', bg: 'rgba(13, 142, 207, 0.14)' },
  guangya: { mark: '鸭', color: '#d4a017', bg: 'rgba(212, 160, 23, 0.14)' },
  tianyi: { mark: '翼', color: '#2f7de1', bg: 'rgba(47, 125, 225, 0.14)' },
};
const CLOUD_STATUS_TEXT = { online: '正常', offline: '异常', unknown: '未验证' };

function providerLabel(provider) {
  return PROVIDER_LABELS[provider] || provider;
}
function providerIcon(provider) {
  return PROVIDER_ICONS[provider] || { mark: '云', color: 'var(--ph-accent)', bg: 'var(--ph-accent-soft)' };
}
function statusText(status) {
  return CLOUD_STATUS_TEXT[status] || status || '未知';
}
function quotaPercent(account) {
  const total = Number(account.quotaTotal) || 0;
  const used = Number(account.quotaUsed) || 0;
  if (!total) return 0;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

function isOngoingItem(item) {
  const count = item.upcoming_episode_count;
  if (count !== undefined && count !== null) return Number(count) > 0;
  return Boolean(item.next_episode_air_date);
}

function applyResult(result) {
  Object.assign(data, result);
  if (!data.follow) data.follow = { available: true, active: [], watching: [], ruleCount: 0, enabledRuleCount: 0 };
  if (!Array.isArray(data.follow.active)) data.follow.active = [];
  if (!Array.isArray(data.follow.watching)) data.follow.watching = [];
  if (!data.downloads) data.downloads = { total: 0, active: [] };
  if (!Array.isArray(data.downloads.active)) data.downloads.active = [];
  if (!Array.isArray(data.cloudAccounts)) data.cloudAccounts = [];
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  try {
    const result = await api.dashboard();
    applyResult(result);
  } catch (error) {
    if (!silent) ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

function openLibraries() {
  router.push('/libraries');
}

const resetBusy = ref(false);
async function confirmReset() {
  try {
    await ElMessageBox.confirm(
      '此操作不可恢复：将清空所有业务数据与其余配置（媒体服务器、媒体条目、分集、资源、转存、任务、追更规则、预定、合集、TMDB 缓存等），其余配置恢复默认值。\n\n仅保留：TMDB API Key、PanSou 配置、网盘配置、下载设置、Webhook 通知。\n\n请输入「清空」以确认：',
      '临时清空数据（危险操作）',
      {
        type: 'warning',
        confirmButtonText: '确认清空',
        cancelButtonText: '取消',
        showInput: true,
        inputPlaceholder: '请输入：清空',
        inputValidator: (value) => (String(value || '').trim() === '清空' ? true : '请输入「清空」以确认'),
      },
    );
  } catch {
    return;
  }
  resetBusy.value = true;
  try {
    const result = await api.resetData();
    try { localStorage.removeItem('panhub-last-transfer-account'); } catch { /* 忽略缓存清理失败 */ }
    ElMessage.success(`已清空 ${result.clearedTables} 张表的数据，保留 ${result.preservedKeys.length} 项配置`);
    await load();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    resetBusy.value = false;
  }
}

let unsubscribe = null;
let timer = null;
let downloadTimer = null;
function scheduleRefresh() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    load(true);
  }, 700);
}

onMounted(() => {
  load();
  unsubscribe = onServerEvent((type) => {
    if (type === 'task.updated' || type === 'library.synced' || type === 'server.updated' || type === 'server.deleted') {
      scheduleRefresh();
    }
  });
  // 下载进度不产生任务事件，存在下载任务时轻量轮询刷新
  downloadTimer = setInterval(() => {
    if (document.hidden) return;
    if (data.downloads?.active?.length) load(true);
  }, 2000);
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
  if (downloadTimer) clearInterval(downloadTimer);
  downloadTimer = null;
});
</script>

<style scoped>
.cloud-storage-row {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 18px;
  align-items: stretch;
  margin-top: 18px;
}
.cloud-storage-overview {
  border-left: 1px solid var(--ph-border);
  padding-left: 18px;
}
.link-chip {
  cursor: pointer;
}
.dash-poster-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 1100px) { .dash-poster-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 900px) { .dash-poster-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .dash-poster-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 560px) { .dash-poster-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.watch-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.watch-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 13px;
}
.watch-card-progress {
  color: var(--ph-text-3);
  font-size: 12.5px;
  white-space: nowrap;
}
.download-card-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.download-card-progress {
  height: 5px;
  border-radius: 99px;
  background: var(--ph-panel-3);
  overflow: hidden;
}
.download-card-progress i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--ph-accent);
  transition: width 0.3s ease;
}
.download-card-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--ph-text-3);
  min-width: 0;
  white-space: nowrap;
}
.download-card-status {
  flex: none;
  font-weight: 600;
  color: var(--ph-text-2);
}
.download-card-status.running { color: var(--ph-accent); }
.download-card-status.failed { color: var(--ph-danger); }
.download-card-count {
  overflow: hidden;
  text-overflow: ellipsis;
}
.run-speed {
  flex: none;
  color: var(--ph-accent);
}
.watch-state {
  font-size: 12.5px;
  font-weight: 650;
  padding: 3px 10px;
  border-radius: 6px;
  background: var(--ph-panel-3);
  color: var(--ph-text-2);
  white-space: nowrap;
}
.watch-state.success { background: var(--ph-success-soft); color: var(--ph-success); }
.watch-state.accent { background: var(--ph-accent-soft); color: var(--ph-accent); }
.watch-state.danger { background: var(--ph-danger-soft); color: var(--ph-danger); }
.watch-state.warn { background: var(--ph-warn-soft); color: var(--ph-warn); }
.watch-state.paused { background: var(--ph-panel-3); color: var(--ph-text-3); }

.storage-ring-row {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 8px 20px 4px;
}
.storage-ring { width: 86px; height: 86px; flex: none; }
.storage-ring-info {
  display: flex;
  flex-direction: column;
  font-size: 13.5px;
  color: var(--ph-text-2);
  line-height: 1.7;
}
.storage-ring-info b { font-size: 17px; color: var(--ph-text); }
.storage-meta { padding: 6px 20px 14px; }
.meta-line {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--ph-border);
  font-size: 14.5px;
  color: var(--ph-text-2);
}
.meta-line:last-of-type {
  border-bottom: none;
}
.meta-line b {
  color: var(--ph-text);
}
.link {
  color: var(--ph-accent);
}
.cloud-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}
.cloud-card {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  padding: 11px 12px;
  background: var(--ph-panel);
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.cloud-card:hover {
  border-color: var(--ph-accent);
  transform: translateY(-1px);
}
.cloud-browse-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: 14.5px;
  color: var(--ph-accent);
}
.cloud-head {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 9px;
}
.cloud-icon {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-size: 14px;
  font-weight: 800;
  letter-spacing: -0.5px;
}
.cloud-ident {
  flex: 1;
  min-width: 0;
}
.cloud-name {
  font-size: 14.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cloud-sub {
  font-size: 14px;
  color: var(--ph-text-3);
  margin-top: 1px;
}
.cloud-status {
  flex: none;
  font-size: 14.5px;
  padding: 2px 7px;
  border-radius: 20px;
  background: var(--ph-panel-3);
  color: var(--ph-text-3);
}
.cloud-status.online {
  background: var(--ph-success-soft, rgba(46, 125, 50, 0.14));
  color: var(--ph-success, #2e7d32);
}
.cloud-status.offline {
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
}
.cloud-quota {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  font-size: 14px;
  color: var(--ph-text-3);
}
.cloud-noquota {
  font-size: 14px;
  color: var(--ph-text-3);
}
@media (max-width: 1100px) {
  .cloud-storage-row {
    grid-template-columns: 1fr;
  }
  .cloud-storage-overview {
    border-left: none;
    border-top: 1px solid var(--ph-border);
    padding-left: 0;
    padding-top: 14px;
  }
}
</style>
