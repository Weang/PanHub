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
      />
      <StatCard
        label="电视剧"
        :value="data.media.series"
        :foot="`${data.media.seasons} 季 · ${data.media.episodes} 集`"
        :icon="VideoCamera"
        tone="success"
        :loading="loading"
        format
      />
      <StatCard
        label="正在追更"
        :value="followCount"
        :foot="followFoot"
        :icon="Refresh"
        tone="accent"
        :loading="loading"
      />
      <StatCard
        label="缺失剧集"
        :value="missingValue"
        :foot="missingFoot"
        :icon="Warning"
        :tone="data.missing.total ? 'danger' : 'muted'"
        :loading="loading"
      />
    </div>

    <section class="ph-card" style="margin-top: 18px">
      <div class="ph-card-head">
        <span class="ph-card-title">
          <el-icon><Cloudy /></el-icon>
          已添加的网盘
        </span>
        <div class="ph-row" style="gap: 8px">
          <span v-if="data.cloudAccounts.length" class="ph-muted" style="font-size: 12px">
            共 {{ data.cloudAccounts.length }} 个账号
          </span>
          <router-link to="/cloud" class="ph-chip accent">管理网盘</router-link>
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
          <router-link to="/follow" class="ph-chip accent">管理追更规则</router-link>
        </div>
      </div>
      <div class="ph-card-body">
        <div v-if="loading" class="ph-muted">加载中…</div>
        <div v-else-if="data.follow.watching.length" class="watch-grid">
          <div
            v-for="item in data.follow.watching"
            :key="item.rule_id"
            class="watch-card"
            @click="$router.push(`/media/${item.media_item_id}`)"
          >
            <div class="watch-poster">
              <img
                v-if="item.poster_url"
                :src="item.poster_url"
                :alt="item.title"
                loading="lazy"
                @error="$event.target.style.display = 'none'"
              />
              <div class="watch-poster-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
              <span v-if="!item.enabled" class="watch-badge paused">已暂停</span>
              <span v-else-if="item.missing_episode_count" class="watch-badge missing">缺 {{ item.missing_episode_count }} 集</span>
              <span v-else-if="isOngoingItem(item)" class="watch-badge watching">追更中</span>
              <span v-else class="watch-badge done">已完整</span>
            </div>
            <div class="watch-meta">
              <div class="watch-title" :title="item.title">{{ item.title }}</div>
              <div class="watch-sub">
                {{ item.year || '年份未知' }} · {{ item.available_aired_episode_count || 0 }}/{{ item.aired_episode_count || 0 }} 集
              </div>
              <div class="watch-progress">
                <div class="watch-progress-fill" :style="{ width: `${completenessOf(item)}%` }" />
              </div>
              <div class="watch-foot">
                <span>{{ item.last_run_at ? fromNow(item.last_run_at) : '尚未运行' }}</span>
                <span v-if="item.last_status" class="ph-chip" :class="statusTone(item.last_status)">
                  {{ statusLabel(item.last_status) }}
                </span>
              </div>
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
            <el-button type="primary" @click="$router.push('/follow')">新建追更规则</el-button>
          </template>
        </EmptyState>
      </div>
    </section>

    <div class="dash-row" style="margin-top: 18px">
      <section class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Warning /></el-icon>
            最近发现的缺失剧集
          </span>
          <router-link to="/missing" class="ph-chip accent">缺失清单</router-link>
        </div>
        <div class="ph-card-body">
          <div v-if="!data.metadata.configured" class="ph-muted" style="padding: 8px 0; font-size: 12.5px">
            配置 TMDB 后即可检测缺失剧集。
            <router-link to="/settings" class="link">去配置</router-link>
          </div>
          <template v-else-if="data.recentMissing.length">
            <div v-for="item in data.recentMissing" :key="item.id" class="missing-mini" @click="$router.push(`/media/${item.mediaItemId}`)">
              <span class="code">{{ episodeCode(item.seasonNumber, item.episodeNumber) }}</span>
              <div class="mini-main">
                <div class="mini-title">{{ item.seriesTitle }}</div>
                <div class="ph-muted mini-sub">{{ item.title || '未命名' }}</div>
              </div>
              <div class="mini-date">{{ item.airDate || '播出日期未知' }}</div>
            </div>
          </template>
          <div v-else class="ph-muted" style="padding: 8px 0; font-size: 12.5px">
            没有发现缺失剧集，或还没有执行过检测。
            <router-link to="/missing" class="link">去检测</router-link>
          </div>
        </div>
      </section>

      <section class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Download /></el-icon>
            最近完成的转存
          </span>
          <router-link to="/cloud" class="ph-chip accent">网盘管理</router-link>
        </div>
        <div class="ph-card-body">
          <template v-if="data.recentTransfers.length">
            <div
              v-for="item in data.recentTransfers"
              :key="item.id"
              class="missing-mini"
              @click="$router.push('/cloud')"
            >
              <TaskStatusTag :status="item.status" />
              <div class="mini-main">
                <div class="mini-title">{{ item.title }}</div>
                <div class="ph-muted mini-sub">
                  {{ item.targetPath }} · {{ item.fileCount || 0 }} 个文件
                </div>
              </div>
              <div class="mini-date">
                {{ item.totalBytes ? formatBytes(item.totalBytes) : (item.finishedAt ? fromNow(item.finishedAt) : '—') }}
              </div>
            </div>
          </template>
          <div v-else class="ph-muted" style="padding: 8px 0; font-size: 12.5px">
            还没有转存记录。到「资源搜索」选一个夸克资源试试。
            <router-link to="/search" class="link">去搜索</router-link>
          </div>
          <div v-if="data.transfer.total" class="meta-line" style="margin-top: 10px">
            <span>累计转存</span>
            <b>{{ data.transfer.completed }} 成功 / {{ data.transfer.failed }} 失败 · {{ formatBytes(data.transfer.totalBytes) }}</b>
          </div>
        </div>
      </section>
    </div>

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
  Download,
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
import TaskStatusTag from '../components/TaskStatusTag.vue';
import FileBrowserDialog from '../components/FileBrowserDialog.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { episodeCode, formatBytes, fromNow } from '../utils/format.js';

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
  recentMissing: [],
  recentTransfers: [],
  transfer: { total: 0, completed: 0, failed: 0, active: 0, totalBytes: 0 },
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
}
.watch-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 12px;
}
.watch-card {
  display: flex;
  gap: 10px;
  padding: 9px;
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  background: var(--ph-panel);
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.watch-card:hover {
  border-color: var(--ph-accent);
  transform: translateY(-1px);
}
.watch-poster {
  position: relative;
  width: 62px;
  flex: 0 0 auto;
  aspect-ratio: 2 / 3;
  border-radius: 7px;
  overflow: hidden;
  background: var(--ph-panel-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.watch-poster img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.watch-poster-fallback {
  font-size: 14px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.watch-badge {
  position: absolute;
  bottom: 3px;
  left: 3px;
  right: 3px;
  font-size: 9.5px;
  text-align: center;
  border-radius: 4px;
  padding: 1px 0;
  color: #fff;
  background: var(--ph-danger);
}
.watch-badge.done {
  background: var(--ph-success, #2e7d32);
}
.watch-badge.watching {
  background: var(--ph-accent, #3d6bff);
}
.watch-badge.paused {
  background: var(--ph-text-3);
}
.watch-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.watch-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.watch-sub {
  font-size: 11px;
  color: var(--ph-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.watch-progress {
  height: 3px;
  border-radius: 2px;
  background: var(--ph-border);
  overflow: hidden;
  margin-top: 2px;
}
.watch-progress-fill {
  height: 100%;
  background: var(--ph-accent);
  border-radius: 2px;
}
.watch-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: var(--ph-text-3);
  margin-top: auto;
}
.watch-foot .ph-chip {
  height: 16px;
  font-size: 9.5px;
  padding: 0 5px;
}
.missing-mini {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--ph-border);
  cursor: pointer;
}
.missing-mini:last-child {
  border-bottom: none;
}
.missing-mini:hover .mini-title {
  color: var(--ph-accent);
}
.missing-mini .code {
  font-family: var(--ph-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--ph-danger);
  flex: none;
}
.mini-main {
  flex: 1;
  min-width: 0;
}
.mini-title {
  font-size: 12.5px;
  font-weight: 600;
  transition: color 0.15s ease;
}
.mini-sub {
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-date {
  font-size: 11px;
  color: var(--ph-text-3);
  flex: none;
}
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
  font-size: 11.5px;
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
  font-size: 11px;
  color: var(--ph-text-3);
  margin-top: 1px;
}
.cloud-status {
  flex: none;
  font-size: 10px;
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
  font-size: 10.5px;
  color: var(--ph-text-3);
}
.cloud-noquota {
  font-size: 11px;
  color: var(--ph-text-3);
}
@media (max-width: 1100px) {
  .dash-row {
    grid-template-columns: 1fr;
  }
}
</style>
