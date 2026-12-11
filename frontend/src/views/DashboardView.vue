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
        label="媒体服务器"
        :value="data.servers.online"
        :suffix="`/ ${data.servers.total}`"
        :foot="serverFoot"
        :icon="Monitor"
        tone="accent"
        :loading="loading"
      />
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
        label="媒体文件"
        :value="data.media.files"
        :foot="`占用 ${formatBytes(data.media.totalSize)}`"
        :icon="Files"
        tone="muted"
        :loading="loading"
        format
      />
    </div>

    <div class="ph-grid cols-4" style="margin-top: 14px">
      <StatCard
        label="媒体库"
        :value="data.libraries.total"
        foot="Emby / Jellyfin / 飞牛影视 的媒体库"
        :icon="Collection"
        :loading="loading"
        format
      />
      <StatCard
        label="待处理任务"
        :value="data.tasks.pending"
        :foot="`执行中 ${data.tasks.running}`"
        :icon="Clock"
        tone="warn"
        :loading="loading"
      />
      <StatCard
        label="失败任务"
        :value="data.tasks.failed"
        foot="可在任务中心重试"
        :icon="Warning"
        tone="danger"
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

    <div class="dash-row" style="margin-top: 18px">
      <section class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Star /></el-icon>
            最近入库
          </span>
          <router-link to="/media" class="ph-chip accent">查看全部</router-link>
        </div>
        <div class="ph-card-body">
          <div v-if="loading" class="ph-muted">加载中…</div>
          <div v-else-if="data.recentMedia.length" class="recent-grid">
            <MediaPoster
              v-for="item in data.recentMedia"
              :key="item.id"
              :item="recentItem(item)"
              @click="$router.push(`/media/${item.id}`)"
            />
          </div>
          <EmptyState
            v-else
            :icon="Film"
            title="还没有入库记录"
            description="添加媒体服务器并执行同步后，最近入库的影视会显示在这里。"
          />
        </div>
      </section>

      <section class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><PieChart /></el-icon>
            各媒体库内容分布
          </span>
        </div>
        <div class="ph-card-body" style="display: flex; flex-direction: column; height: calc(100% - 46px)">
          <BarChart :data="chartData" />
          <div class="ph-spacer" />
          <div class="mini-stats">
            <div><b>{{ data.media.movies }}</b><span>电影</span></div>
            <div><b>{{ data.media.series }}</b><span>电视剧</span></div>
            <div><b>{{ data.media.episodes }}</b><span>剧集</span></div>
            <div><b>{{ formatBytes(data.media.totalSize) }}</b><span>占用空间</span></div>
          </div>
          <div class="chart-foot">
            <span>合计 {{ totalMediaInLibraries }} 部影视</span>
            <span>{{ data.libraries.total }} 个媒体库</span>
          </div>
        </div>
      </section>
    </div>

    <div class="dash-row" style="margin-top: 18px">
      <section class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Connection /></el-icon>
            媒体服务器状态
          </span>
          <router-link to="/libraries" class="ph-chip accent">管理</router-link>
        </div>
        <div class="ph-card-body">
          <div v-if="!data.servers.items.length" class="ph-muted" style="padding: 8px 0">
            还没有添加媒体服务器。
          </div>
          <div v-for="server in data.servers.items" :key="server.id" class="server-row" @click="$router.push(`/libraries/${server.id}`)">
            <span class="ph-dot" :class="server.status" />
            <div style="flex: 1; min-width: 0">
              <div class="server-row-name">
                {{ server.name }}
                <span class="ph-chip">{{ server.typeLabel }}</span>
              </div>
              <div class="ph-muted server-row-sub">
                {{ server.serverName || server.baseUrl }}
                <template v-if="server.serverVersion"> · v{{ server.serverVersion }}</template>
              </div>
            </div>
            <div class="server-row-meta">
              <div>{{ server.counts.movies }} 部电影 / {{ server.counts.series }} 部剧</div>
              <div class="ph-muted">同步：{{ fromNow(server.lastSyncAt) }}</div>
            </div>
          </div>
        </div>
      </section>

      <section class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Tickets /></el-icon>
            最近任务
          </span>
          <router-link to="/tasks" class="ph-chip accent">任务中心</router-link>
        </div>
        <div class="ph-card-body">
          <div v-if="!data.recentTasks.length" class="ph-muted" style="padding: 8px 0">暂无任务记录。</div>
          <div v-for="task in data.recentTasks" :key="task.id" class="task-row">
            <TaskStatusTag :status="task.status" />
            <div style="flex: 1; min-width: 0">
              <div class="task-row-title">{{ task.typeLabel }}</div>
              <div class="ph-muted task-row-sub">{{ task.currentStep || '—' }}</div>
            </div>
            <div class="ph-muted task-row-time">{{ fromNow(task.createdAt) }}</div>
          </div>
        </div>
      </section>
    </div>

    <div class="dash-row dash-row-3" style="margin-top: 18px">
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
            <el-icon><Collection /></el-icon>
            TMDB 元数据
          </span>
          <span class="ph-chip" :class="data.metadata.configured ? 'success' : 'warn'">
            {{ data.metadata.configured ? '已配置' : '未配置' }}
          </span>
        </div>
        <div class="ph-card-body">
          <div class="meta-line">
            <span>已匹配条目</span>
            <b>{{ data.metadata.matched }} / {{ data.metadata.total }}</b>
          </div>
          <div class="meta-line">
            <span>未匹配</span>
            <b>{{ data.missing.unmatched }}</b>
          </div>
          <div class="meta-line">
            <span>刷新间隔</span>
            <b>{{ data.metadata.refreshDays }} 天</b>
          </div>
          <div class="meta-line">
            <span>最近扫描</span>
            <b>{{ data.missing.lastScannedAt ? fromNow(data.missing.lastScannedAt) : '从未' }}</b>
          </div>
          <div class="ph-row" style="margin-top: 12px; gap: 8px">
            <router-link to="/missing">
              <el-button size="small" type="primary" plain>缺失检测</el-button>
            </router-link>
            <router-link to="/settings">
              <el-button size="small">TMDB 设置</el-button>
            </router-link>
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

    <section class="ph-card pad system-strip" style="margin-top: 18px">
      <div class="ph-row wrap" style="gap: 22px">
        <span class="ph-muted">版本 <b style="color: var(--ph-text)">v{{ data.system.version }}</b></span>
        <span class="ph-muted">运行 <b style="color: var(--ph-text)">{{ formatDuration(data.system.uptimeSeconds) }}</b></span>
        <span class="ph-muted">Node <b style="color: var(--ph-text)">{{ data.system.node }}</b></span>
        <span class="ph-muted">数据库 <b style="color: var(--ph-text)">{{ formatBytes(data.system.dbSize) }}</b></span>
        <span class="ph-muted">SSE 客户端 <b style="color: var(--ph-text)">{{ data.system.sseClients }}</b></span>
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  Clock,
  Collection,
  Connection,
  Film,
  Download,
  Files,
  Monitor,
  PieChart,
  QuestionFilled,
  Refresh,
  Star,
  Tickets,
  VideoCamera,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import MediaPoster from '../components/MediaPoster.vue';
import BarChart from '../components/BarChart.vue';
import EmptyState from '../components/EmptyState.vue';
import TaskStatusTag from '../components/TaskStatusTag.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { episodeCode, formatBytes, formatDuration, fromNow } from '../utils/format.js';


const router = useRouter();
const loading = ref(true);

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
  recentMedia: [],
  recentTasks: [],
  system: { version: '0.1.0', uptimeSeconds: 0, node: '-', dbSize: 0, sseClients: 0 },
};

const data = reactive(JSON.parse(JSON.stringify(emptyState)));

const serverFoot = computed(() => {
  if (!data.servers.total) return '尚未添加媒体服务器';
  return `在线 ${data.servers.online} · 离线 ${data.servers.offline + data.servers.unknown}`;
});

const missingValue = computed(() => (data.missing.available ? data.missing.total : '—'));

const missingFoot = computed(() => {
  if (!data.missing.available) return '需要配置 TMDB 才能检测';
  if (!data.missing.lastScannedAt) return '尚未执行检测';
  return `${data.missing.seriesWithMissing} 部剧存在缺失`;
});

const chartData = computed(() =>
  (data.libraries.items || []).map((item) => ({
    label: `${item.server_name ? `${item.server_name} · ` : ''}${item.name}`,
    value: (item.movies || 0) + (item.series || 0),
  })),
);

const totalMediaInLibraries = computed(() =>
  (data.libraries.items || []).reduce((sum, item) => sum + (item.movies || 0) + (item.series || 0), 0),
);

function recentItem(item) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    year: item.year,
    posterUrl: item.poster_url,
    fileCount: item.file_count,
    seasonCount: item.season_count,
    episodeCount: item.episode_count,
    serverCount: item.server_count || 1,
  };
}

function applyResult(result) {
  Object.assign(data, result);
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  try {
    const result = await api.dashboard();
    applyResult(result);
  } catch (error) {
    if (!silent) {
      // 首次加载失败时保留空态并通过消息提示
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
.dash-row-3 {
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1.2fr);
}
.dash-row {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}
.recent-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.server-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--ph-border);
  cursor: pointer;
}
.server-row:last-child {
  border-bottom: none;
}
.server-row:hover .server-row-name {
  color: var(--ph-accent);
}
.server-row-name {
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  transition: color 0.15s ease;
}
.server-row-sub {
  font-size: 11.5px;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 340px;
}
.server-row-meta {
  text-align: right;
  font-size: 11.5px;
  color: var(--ph-text-2);
  white-space: nowrap;
}
.task-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--ph-border);
}
.task-row:last-child {
  border-bottom: none;
}
.task-row-title {
  font-size: 12.5px;
  font-weight: 550;
}
.task-row-sub {
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 300px;
}
.task-row-time {
  font-size: 11.5px;
  white-space: nowrap;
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
.system-strip {
  padding: 14px 20px;
}
.mini-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--ph-border);
  border-radius: 10px;
  overflow: hidden;
  margin-top: 16px;
}
.mini-stats > div {
  background: var(--ph-panel-2);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mini-stats b {
  font-size: 15px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.mini-stats span {
  font-size: 11px;
  color: var(--ph-text-3);
}
.chart-foot {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--ph-border);
  font-size: 12px;
  color: var(--ph-text-3);
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
@media (max-width: 1100px) {
  .dash-row-3 {
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1.2fr);
}
.dash-row {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 640px) {
  .recent-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
