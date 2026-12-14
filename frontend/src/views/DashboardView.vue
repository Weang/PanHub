<template>
  <div>
    <PageHeader title="系统概览" description="所有数据来自已同步的媒体库，没有同步就没有数据。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
        <el-button type="primary" @click="openLibraries">
          <el-icon><Monitor /></el-icon>
          <span>管理媒体服务器</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-grid cols-4">
      <StatCard
        label="电影"
        :value="data.media.movies"
        foot="已同步的电影条目"
        :icon="Film"
        :loading="loading"
        format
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
      >
        <template #delta>{{ data.media.seasons }} 季</template>
      </StatCard>
      <StatCard
        label="正在追更"
        :value="followCount"
        :foot="followFoot"
        :icon="Refresh"
        tone="accent"
        :loading="loading"
      >
        <template v-if="data.follow.active?.length" #delta>{{ data.follow.active.length }} 进行中</template>
      </StatCard>
      <StatCard
        label="缺失剧集"
        :value="missingValue"
        :foot="missingFoot"
        :icon="Warning"
        :tone="data.missing.total ? 'danger' : 'muted'"
        :loading="loading"
      >
        <template v-if="data.missing.seriesWithMissing" #delta>{{ data.missing.seriesWithMissing }} 部剧</template>
      </StatCard>
    </div>

    <div class="dash-row">
    <section class="ph-card">
      <div class="ph-card-head">
        <span class="ph-card-title">
          <el-icon><Cloudy /></el-icon>
          已添加的网盘
        </span>
        <div class="ph-row" style="gap: 8px">
          <span v-if="data.cloudAccounts.length" class="ph-muted" style="font-size: 12px">
            共 {{ data.cloudAccounts.length }} 个账号
          </span>
          <span class="ph-chip accent link-chip" @click="$router.push('/cloud')">管理网盘</span>
        </div>
      </div>
      <div class="ph-card-body">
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
                <div class="cloud-sub">{{ providerLabel(account.provider) }}<template v-if="account.isDefault"> · 默认</template></div>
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
    </section>

    <section class="ph-card">
      <div class="ph-card-head">
        <span class="ph-card-title">存储概览</span>
        <span class="ph-chip link-chip" style="color: var(--ph-accent)" @click="$router.push('/cloud')">详情</span>
      </div>
      <div class="ph-card-body">
        <div class="storage-ring-row">
          <svg class="storage-ring" viewBox="0 0 86 86" aria-hidden="true">
            <circle cx="43" cy="43" r="34" fill="none" :stroke="'var(--ph-panel-3)'" stroke-width="9" />
            <circle
              cx="43" cy="43" r="34" fill="none" :stroke="'var(--ph-accent)'" stroke-width="9"
              stroke-linecap="round" :stroke-dasharray="RING_CIRC" :stroke-dashoffset="ringOffset"
              transform="rotate(-90 43 43)"
            />
            <text x="43" y="48" text-anchor="middle" font-size="16" font-weight="700" :fill="'var(--ph-text)'">{{ storagePercent }}%</text>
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
    </section>
    </div>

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
          <span class="ph-chip accent link-chip" @click="$router.push('/follow')">管理追更规则</span>
        </div>
      </div>
      <div class="ph-card-body">
        <div v-if="loading" class="ph-muted">加载中…</div>
        <div v-else-if="data.follow.watching.length" class="watch-list">
          <div
            v-for="item in data.follow.watching"
            :key="item.rule_id"
            class="watch-row"
            @click="$router.push(`/media/${item.media_item_id}`)"
          >
            <div class="watch-thumb">
              <img
                v-if="item.poster_url"
                :src="item.poster_url"
                :alt="item.title"
                loading="lazy"
                @error="$event.target.style.display = 'none'"
              />
              <div v-else class="watch-thumb-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
            </div>
            <div class="watch-row-info">
              <div class="watch-row-title" :title="item.title">{{ item.title }}</div>
              <div class="watch-row-sub">
                已入库 {{ item.available_aired_episode_count || 0 }} / {{ item.aired_episode_count || 0 }} 集
                · 上次检查 {{ item.last_run_at ? fromNow(item.last_run_at) : '尚未运行' }}
              </div>
              <div class="watch-row-progress"><i :style="{ width: `${completenessOf(item)}%` }" /></div>
            </div>
            <span v-if="!item.enabled" class="watch-state paused">已暂停</span>
            <span v-else-if="item.missing_episode_count" class="watch-state danger">缺 {{ item.missing_episode_count }} 集</span>
            <span v-else-if="item.last_status" class="watch-state" :class="statusTone(item.last_status)">
              {{ statusLabel(item.last_status) }}
            </span>
            <span v-else-if="isOngoingItem(item)" class="watch-state accent">追更中</span>
            <span v-else class="watch-state success">已完整</span>
          </div>
        </div>
        <EmptyState
          v-else
          :icon="Refresh"
          title="还没有追更规则"
          description="到「自动追更」为正在更新的剧集建立规则，PanHub 会定期检查缺失集并自动补集。"
        >
          <template #actions>
            <el-button type="primary" @click="$router.push('/follow')">新建追更规则</el-button>
          </template>
        </EmptyState>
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
import {
  Cloudy,
  Film,
  FolderOpened,
  Monitor,
  Refresh,
  VideoCamera,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import FileBrowserDialog from '../components/FileBrowserDialog.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { formatBytes, fromNow } from '../utils/format.js';

const router = useRouter();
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
  cloudAccounts: [],
};

const data = reactive(JSON.parse(JSON.stringify(emptyState)));

const followCount = computed(() => data.follow.enabledRuleCount ?? data.follow.watching.length);
const followFoot = computed(() => {
  if (!data.follow.ruleCount) return '还没有追更规则';
  const active = data.follow.active?.length || 0;
  return active ? `${active} 个补集任务进行中` : `共 ${data.follow.ruleCount} 条规则`;
});

const missingValue = computed(() => (data.missing.available ? data.missing.total : '—'));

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

const missingFoot = computed(() => {
  if (!data.missing.available) return '需要配置 TMDB 才能检测';
  if (!data.missing.lastScannedAt) return '尚未执行检测';
  return `${data.missing.seriesWithMissing} 部剧存在缺失`;
});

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

function completenessOf(item) {
  if (item.completeness !== null && item.completeness !== undefined) {
    return Math.round(Number(item.completeness) * 100);
  }
  const aired = Number(item.aired_episode_count) || 0;
  if (!aired) return 0;
  return Math.round(((Number(item.available_aired_episode_count) || 0) / aired) * 100);
}

function isOngoingItem(item) {
  const status = String(item.tmdb_status || '').toLowerCase();
  if (['returning series', 'in production', 'planned', 'upcoming'].includes(status)) return true;
  if (item.in_production) return true;
  return Boolean(item.next_episode_air_date);
}

function applyResult(result) {
  Object.assign(data, result);
  if (!data.follow) data.follow = { available: true, active: [], watching: [], ruleCount: 0, enabledRuleCount: 0 };
  if (!Array.isArray(data.follow.active)) data.follow.active = [];
  if (!Array.isArray(data.follow.watching)) data.follow.watching = [];
  if (!Array.isArray(data.cloudAccounts)) data.cloudAccounts = [];
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  try {
    const result = await api.dashboard();
    applyResult(result);
  } catch (error) {
    if (!silent) {
      const { ElMessage } = await import('element-plus');
      ElMessage.error(error.message);
    }
  } finally {
    loading.value = false;
  }
}

function openLibraries() {
  router.push('/libraries');
}

let unsubscribe = null;
let timer = null;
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
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
});
</script>

<style scoped>
.dash-row {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
  margin-top: 18px;
}
.link-chip {
  cursor: pointer;
}
.watch-list {
  display: grid;
  gap: 10px;
}
.watch-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 12px;
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.watch-row:hover {
  border-color: var(--ph-accent);
  background: var(--ph-panel-2);
}
.watch-thumb {
  width: 46px;
  height: 64px;
  flex: none;
  border-radius: 7px;
  overflow: hidden;
  background: var(--ph-panel-3);
}
.watch-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.watch-thumb-fallback {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  color: var(--ph-text-2);
}
.watch-row-info {
  flex: 1;
  min-width: 0;
}
.watch-row-title {
  font-size: 13px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.watch-row-sub {
  font-size: 11px;
  color: var(--ph-text-3);
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.watch-row-progress {
  height: 5px;
  border-radius: 99px;
  background: var(--ph-panel-3);
  overflow: hidden;
  margin-top: 8px;
  max-width: 300px;
}
.watch-row-progress i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--ph-accent);
}
.watch-state {
  flex: none;
  font-size: 10.5px;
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
  font-size: 11.5px;
  color: var(--ph-text-2);
  line-height: 1.7;
}
.storage-ring-info b { font-size: 15px; color: var(--ph-text); }
.storage-meta { padding: 6px 20px 14px; }
.meta-line {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--ph-border);
  font-size: 12.5px;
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
  font-size: 12.5px;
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
  font-size: 12px;
  font-weight: 800;
  letter-spacing: -0.5px;
}
.cloud-ident {
  flex: 1;
  min-width: 0;
}
.cloud-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cloud-sub {
  font-size: 12px;
  color: var(--ph-text-3);
  margin-top: 1px;
}
.cloud-status {
  flex: none;
  font-size: 12.5px;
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
  font-size: 12px;
  color: var(--ph-text-3);
}
.cloud-noquota {
  font-size: 12px;
  color: var(--ph-text-3);
}
@media (max-width: 1100px) {
  .dash-row {
    grid-template-columns: 1fr;
  }
}
</style>
