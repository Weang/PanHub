<template>
  <div>
    <PageHeader title="下载管理" description="查看「添加入库」时勾选下载到本地的记录，同一部剧集/电影的多次下载会归到一个分组。入库任务整理完成后，下载由独立任务在后台执行，可在此查看进度。">
      <template #actions>
        <el-button type="primary" @click="$router.push('/resource-search')">
          <el-icon><Search /></el-icon>
          <span>搜索资源</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad tab-bar">
      <div class="type-tabs">
        <button
          v-for="tab in statusTabs"
          :key="tab.key"
          type="button"
          class="type-tab"
          :class="{ 'is-active': activeTab === tab.key }"
          @click="selectTab(tab.key)"
        >{{ tab.label }}</button>
      </div>
      <span class="ph-muted" style="font-size: 14.5px">共 {{ totalGroups }} 个分组 · {{ totalRuns }} 条下载记录</span>
    </div>

    <div class="ph-card" style="margin-top: 14px">
      <el-table
        v-loading="loading"
        :data="groups"
        size="small"
        row-key="key"
        :expand-row-keys="expandedKeys"
        :row-class-name="groupRowClass"
        @row-click="onGroupRowClick"
        @expand-change="onGroupExpandChange"
      >
        <el-table-column type="expand">
          <template #default="{ row: group }">
            <div class="group-files" @click.stop>
              <div class="group-files-title">文件下载进度（{{ groupFiles(group).length }}）</div>
              <el-table :data="groupFiles(group)" size="small" class="file-progress-table" :row-key="fileRowKey">
                <el-table-column label="文件" min-width="220">
                  <template #default="{ row: file }">
                    <div class="file-name" :title="file.destPath || file.name">{{ file.name || '—' }}</div>
                  </template>
                </el-table-column>
                <el-table-column label="状态" width="100">
                  <template #default="{ row: file }">
                    <el-tag :type="fileStatusTag(file.status)" size="small" effect="light">{{ fileStatusText(file.status) }}</el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="进度" min-width="180">
                  <template #default="{ row: file }">
                    <el-progress
                      v-if="file.total > 0 && ['downloading', 'completed'].includes(file.status)"
                      :percentage="filePercent(file)"
                      :status="file.status === 'completed' ? 'success' : undefined"
                    />
                    <span v-else class="ph-muted">—</span>
                  </template>
                </el-table-column>
                <el-table-column label="大小" width="120" align="right">
                  <template #default="{ row: file }">
                    <span class="ph-muted">{{ file.total > 0 ? formatBytes(file.total) : '—' }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="操作" width="90" align="center">
                  <template #default="{ row: file }">
                    <el-button
                      v-if="canPauseFile(file)"
                      size="small"
                      plain
                      :loading="fileActionKey === `${file.runId}:${file.fid}`"
                      @click.stop="pauseFile(group, file)"
                    >暂停</el-button>
                    <el-button
                      v-else-if="canResumeFile(file)"
                      size="small"
                      type="primary"
                      plain
                      :loading="fileActionKey === `${file.runId}:${file.fid}`"
                      @click.stop="resumeFile(group, file)"
                    >继续</el-button>
                    <span v-else class="ph-muted">—</span>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="影视" min-width="140">
          <template #default="{ row: group }">
            <div class="run-title">{{ group.title || `TMDB ${group.tmdbId}` }}</div>
            <div class="ph-muted run-sub">
              {{ group.type === 'series' ? '电视剧' : '电影' }}
              <template v-if="group.runs.length > 1"> · {{ group.runs.length }} 次下载</template>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row: group }">
            <el-tag :type="statusTag(group.status)" size="small" effect="light">{{ statusText(group.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="下载进度" width="90" align="center">
          <template #default="{ row: group }">{{ group.downloadedFiles ?? 0 }} / {{ group.totalFiles ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="下载速度" width="96" align="center">
          <template #default="{ row: group }">
            <span v-if="hasRunning(group)" class="run-speed">{{ groupSpeedText(group) }}</span>
            <span v-else class="ph-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="删除网盘" width="96" align="center">
          <template #default="{ row: group }">{{ group.deletedCloudFiles ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="本地目录" min-width="140">
          <template #default="{ row: group }"><span class="ph-muted" :title="group.localDir || ''">{{ group.localDir || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="创建时间" width="140">
          <template #default="{ row: group }"><span class="ph-muted">{{ formatDateTime(group.createdAt) }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="150" align="center" fixed="right">
          <template #default="{ row: group }">
            <div class="row-actions">
              <el-button
                v-if="hasPausable(group)"
                size="small"
                plain
                :loading="groupActionKey === `${group.key}:pause`"
                @click.stop="pauseGroup(group)"
              >暂停</el-button>
              <el-button
                v-if="hasPaused(group)"
                type="primary"
                size="small"
                plain
                :loading="groupActionKey === `${group.key}:resume`"
                @click.stop="resumeGroup(group)"
              >继续</el-button>
              <el-button
                v-if="hasCancellable(group)"
                type="danger"
                size="small"
                plain
                :loading="groupActionKey === `${group.key}:cancel`"
                @click.stop="cancelGroup(group)"
              >取消</el-button>
              <el-button
                v-if="hasCancelled(group)"
                type="danger"
                size="small"
                plain
                :loading="groupActionKey === `${group.key}:delete`"
                @click.stop="deleteGroup(group)"
              >删除</el-button>
              <span v-if="!hasGroupActions(group)" class="ph-muted">—</span>
            </div>
          </template>
        </el-table-column>
        <template #empty>
          <EmptyState
            :icon="Download"
            title="暂无本地下载记录"
            description="在影视详情的添加入库弹窗中勾选「下载到本地」，下载完成后这里会显示记录。"
          />
        </template>
      </el-table>

      <div v-if="groups.length" class="load-more">
        <span v-if="loadingMore" class="ph-muted">加载中…</span>
        <span v-else-if="hasMore" class="ph-muted">还有更多分组，点击加载更多</span>
        <span v-else class="ph-muted">已加载全部 {{ totalGroups }} 个分组</span>
        <el-button v-if="hasMore && !loadingMore" size="small" text type="primary" @click="loadMore">加载更多</el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Download, Search } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { formatBytes, formatDateTime } from '../utils/format.js';

const statusTabs = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'failed', label: '失败' },
];

const activeTab = ref('all');
const groups = ref([]);
const groupActionKey = ref('');
const fileActionKey = ref('');
const expandedKeys = ref([]);
const totalGroups = ref(0);
const totalRuns = ref(0);
const page = ref(1);
const loading = ref(true);
const loadingMore = ref(false);
const hasMore = ref(false);
const pageSize = 30;

function statusTag(status) {
  return { pending: 'info', running: 'warning', paused: 'info', completed: 'success', partial: 'warning', failed: 'danger', cancelled: 'info' }[status] || 'info';
}

function statusText(status) {
  return { pending: '等待中', running: '下载中', paused: '已暂停', completed: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消' }[status] || status || '未知';
}

function fileStatusText(status) {
  return { pending: '等待中', downloading: '下载中', paused: '已暂停', completed: '已完成', failed: '失败', cancelled: '已取消' }[status] || status || '未知';
}

function fileStatusTag(status) {
  return { pending: 'info', downloading: 'warning', paused: 'info', completed: 'success', failed: 'danger', cancelled: 'info' }[status] || 'info';
}

function hasRunning(group) {
  return group.runs.some((run) => run.status === 'running');
}

function hasPausable(group) {
  return group.runs.some((run) => ['pending', 'running'].includes(run.status));
}

function hasPaused(group) {
  return group.runs.some((run) => run.status === 'paused');
}

function hasCancellable(group) {
  return group.runs.some((run) => ['pending', 'running', 'paused'].includes(run.status));
}

function hasCancelled(group) {
  return group.runs.some((run) => run.status === 'cancelled');
}

function hasGroupActions(group) {
  return hasPausable(group) || hasPaused(group) || hasCancellable(group) || hasCancelled(group);
}

function findRun(group, runId) {
  return (group.runs || []).find((run) => run.id === runId) || null;
}

/** 把分组下所有下载记录的文件进度合并成一个列表（不再区分下载批次） */
function groupFiles(group) {
  const files = [];
  for (const run of group.runs || []) {
    (run.fileStates || []).forEach((state, index) => {
      files.push({
        ...state,
        runId: run.id,
        runStatus: run.status,
        fileIndex: index,
      });
    });
  }
  return files;
}

function fileRowKey(file) {
  return `${file.runId}:${file.fid}:${file.fileIndex}`;
}

function canPauseFile(file) {
  return ['pending', 'running'].includes(file.runStatus) && ['pending', 'downloading'].includes(file.status);
}

function canResumeFile(file) {
  return file.status === 'paused'
    && (file.runStatus === 'paused' || ['pending', 'running'].includes(file.runStatus));
}

function filePercent(file) {
  if (!file.total) return 0;
  return Math.min(100, Math.round((file.received / file.total) * 100));
}

function groupSpeedText(group) {
  const speed = Number(group.speedBps) || 0;
  if (speed <= 0) return '测速中…';
  return `${formatBytes(speed)}/s`;
}

function selectTab(key) {
  if (activeTab.value === key) return;
  activeTab.value = key;
  expandedKeys.value = [];
  load(true);
}

function groupRowClass({ row }) {
  return expandedKeys.value.includes(row.key) ? 'run-row is-expanded' : 'run-row';
}

function onGroupExpandChange(row, expandedRows) {
  if (Array.isArray(expandedRows)) {
    expandedKeys.value = expandedRows.map((item) => item.key);
  } else {
    expandedKeys.value = expandedRows
      ? [...new Set([...expandedKeys.value, row.key])]
      : expandedKeys.value.filter((key) => key !== row.key);
  }
}

function onGroupRowClick(row, column, event) {
  // 箭头本身由表格展开逻辑处理，这里只响应行其他区域的点击
  if (event?.target?.closest?.('.el-table__expand-icon')) return;
  if (expandedKeys.value.includes(row.key)) {
    expandedKeys.value = expandedKeys.value.filter((key) => key !== row.key);
  } else {
    expandedKeys.value = [...expandedKeys.value, row.key];
  }
}

// 把接口返回的最新下载记录原地同步到当前行，避免整表重渲染
function applyRunUpdate(row, updated) {
  if (!updated) return;
  for (const key of ['status', 'downloadedFiles', 'deletedCloudFiles', 'message', 'error', 'speedBps', 'receivedBytes', 'totalBytes', 'finishedAt', 'updatedAt']) {
    if (updated[key] !== undefined) row[key] = updated[key];
  }
  patchFileStates(row, updated.fileStates);
}

async function refreshSilently() {
  await load(true, { silent: true });
}

async function pauseFile(group, file) {
  const run = findRun(group, file.runId);
  if (!run) return;
  fileActionKey.value = `${file.runId}:${file.fid}`;
  try {
    const result = await api.downloads.pauseFile(file.runId, file.fid);
    applyRunUpdate(run, result);
  } catch (error) {
    ElMessage.error(error.message || '暂停文件失败');
  } finally {
    fileActionKey.value = '';
  }
}

async function resumeFile(group, file) {
  const run = findRun(group, file.runId);
  if (!run) return;
  fileActionKey.value = `${file.runId}:${file.fid}`;
  try {
    const result = await api.downloads.resumeFile(file.runId, file.fid);
    applyRunUpdate(run, result);
    await refreshSilently();
  } catch (error) {
    ElMessage.error(error.message || '继续文件失败');
  } finally {
    fileActionKey.value = '';
  }
}

async function pauseGroup(group) {
  const targets = group.runs.filter((run) => ['pending', 'running'].includes(run.status));
  if (!targets.length) return;
  groupActionKey.value = `${group.key}:pause`;
  try {
    for (const run of targets) {
      const result = await api.downloads.pauseRun(run.id);
      applyRunUpdate(run, result);
    }
    ElMessage.success('已暂停该分组下载');
    await refreshSilently();
  } catch (error) {
    ElMessage.error(error.message || '暂停失败');
  } finally {
    groupActionKey.value = '';
  }
}

async function resumeGroup(group) {
  const targets = group.runs.filter((run) => run.status === 'paused');
  if (!targets.length) return;
  groupActionKey.value = `${group.key}:resume`;
  try {
    for (const run of targets) {
      const result = await api.downloads.resumeRun(run.id);
      applyRunUpdate(run, result);
    }
    ElMessage.success('已继续该分组下载');
    await refreshSilently();
  } catch (error) {
    ElMessage.error(error.message || '继续失败');
  } finally {
    groupActionKey.value = '';
  }
}

async function cancelGroup(group) {
  const targets = group.runs.filter((run) => ['pending', 'running', 'paused'].includes(run.status));
  if (!targets.length) return;
  try {
    const tip = targets.length > 1
      ? `取消后「${group.title || `TMDB ${group.tmdbId}`}」该分组下 ${targets.length} 个进行/暂停中的下载会停止，本地已下载文件将被清理，并撤销对应入库。确定继续吗？`
      : `取消后「${group.title || `TMDB ${group.tmdbId}`}」的下载会停止，本地已下载文件将被清理，并撤销这次入库。确定继续吗？`;
    await ElMessageBox.confirm(tip, '取消下载', { type: 'warning', confirmButtonText: '确定取消', cancelButtonText: '返回' });
  } catch {
    return;
  }
  groupActionKey.value = `${group.key}:cancel`;
  try {
    for (const run of targets) {
      const result = await api.downloads.cancel(run.id);
      applyRunUpdate(run, result);
    }
    ElMessage.success('已取消该分组下载并撤销入库');
    await refreshSilently();
  } catch (error) {
    ElMessage.error(error.message || '取消失败');
  } finally {
    groupActionKey.value = '';
  }
}

async function deleteGroup(group) {
  const targets = group.runs.filter((run) => run.status === 'cancelled');
  if (!targets.length) return;
  try {
    await ElMessageBox.confirm(
      targets.length > 1 ? `确定删除该分组下 ${targets.length} 条已取消的下载记录吗？` : '确定删除这条已取消的下载记录吗？',
      '删除下载记录',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '返回' },
    );
  } catch {
    return;
  }
  groupActionKey.value = `${group.key}:delete`;
  try {
    for (const run of targets) {
      await api.downloads.remove(run.id);
    }
    ElMessage.success('已删除下载记录');
    await refreshSilently();
  } catch (error) {
    ElMessage.error(error.message || '删除失败');
  } finally {
    groupActionKey.value = '';
  }
}

function cleanupExpandedState() {
  const keys = new Set(groups.value.map((group) => group.key));
  expandedKeys.value = expandedKeys.value.filter((key) => keys.has(key));
}

async function load(reset = true, { silent = false } = {}) {
  if (reset) {
    if (!silent) loading.value = true;
  } else {
    loadingMore.value = true;
  }
  const nextPage = reset ? 1 : page.value + 1;
  try {
    const result = await api.downloads.groups({ page: nextPage, pageSize, tab: activeTab.value });
    const items = Array.isArray(result?.items) ? result.items : [];
    groups.value = reset ? items : [...groups.value, ...items];
    totalGroups.value = Number(result?.total) || 0;
    totalRuns.value = Number(result?.totalRuns) || 0;
    page.value = nextPage;
    hasMore.value = groups.value.length < totalGroups.value;
    if (reset) cleanupExpandedState();
  } catch {
    if (reset) {
      groups.value = [];
      totalGroups.value = 0;
      totalRuns.value = 0;
      hasMore.value = false;
    }
  } finally {
    if (!silent) loading.value = false;
    loadingMore.value = false;
  }
}

function loadMore() {
  if (!loadingMore.value) load(false);
}

let pollTimer = null;
let polling = false;

// 原地更新行内字段，避免替换数组/对象导致整张表重渲染
function patchFileStates(target, nextStates) {
  if (!Array.isArray(nextStates)) return;
  if (!Array.isArray(target.fileStates) || target.fileStates.length !== nextStates.length) {
    target.fileStates = nextStates;
    return;
  }
  nextStates.forEach((next, index) => {
    const current = target.fileStates[index];
    if (!current) return;
    for (const key of ['status', 'received', 'total', 'error', 'destPath', 'name', 'fid']) {
      if (next[key] !== undefined && current[key] !== next[key]) current[key] = next[key];
    }
  });
}

function patchRun(run, next) {
  for (const key of ['status', 'downloadedFiles', 'deletedCloudFiles', 'message', 'error', 'speedBps', 'receivedBytes', 'totalBytes', 'finishedAt', 'updatedAt']) {
    if (next[key] !== undefined && run[key] !== next[key]) run[key] = next[key];
  }
  patchFileStates(run, next.fileStates);
}

/** 轮询同步分组数据，返回结构是否变化（如批次完成/被过滤，需要整页重载） */
function patchGroups(items) {
  const byKey = new Map(items.map((item) => [item.key, item]));
  let structureChanged = false;
  groups.value.forEach((group, index) => {
    const next = byKey.get(group.key);
    if (!next) {
      // 超出轮询页的旧分组不处理；页内的说明该分组已不在当前页签结果中
      if (index < items.length) structureChanged = true;
      return;
    }
    const sameRuns = group.runs.length === next.runs.length
      && group.runs.every((run, runIndex) => run.id === next.runs[runIndex].id);
    if (!sameRuns) {
      structureChanged = true;
      return;
    }
    for (const key of ['status', 'totalFiles', 'downloadedFiles', 'deletedCloudFiles', 'speedBps', 'receivedBytes', 'totalBytes', 'localDir', 'createdAt', 'updatedAt']) {
      if (next[key] !== undefined && group[key] !== next[key]) group[key] = next[key];
    }
    if (Array.isArray(next.localDirs)) group.localDirs = next.localDirs;
    group.runs.forEach((run, runIndex) => patchRun(run, next.runs[runIndex]));
  });
  return structureChanged;
}

async function pollActive() {
  if (polling || loading.value) return;
  const hasActive = groups.value.some((group) => group.runs.some((run) => ['pending', 'running'].includes(run.status)));
  if (!hasActive || !groups.value.length) return;
  polling = true;
  try {
    const count = Math.min(Math.max(groups.value.length, 1), 100);
    const result = await api.downloads.groups({ page: 1, pageSize: count, tab: activeTab.value });
    const items = Array.isArray(result?.items) ? result.items : [];
    if (!items.length) {
      if (groups.value.length) await refreshSilently();
      return;
    }
    const structureChanged = patchGroups(items);
    if (structureChanged) await refreshSilently();
  } catch {
    // 轮询失败不打断页面
  } finally {
    polling = false;
  }
}

onMounted(() => {
  load();
  pollTimer = setInterval(pollActive, 1000);
});

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
});
</script>

<style scoped>
.tab-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 14px 16px;
}
.type-tabs {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--ph-panel-3);
  gap: 2px;
}
.type-tab {
  border: none;
  background: transparent;
  color: var(--ph-text-2);
  font-size: 17px;
  font-weight: 500;
  padding: 7px 18px;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.type-tab:hover {
  color: var(--ph-text);
}
.type-tab.is-active {
  background: var(--ph-panel);
  color: var(--ph-accent);
  box-shadow: var(--ph-shadow-sm);
  font-weight: 600;
}
.run-title { font-weight: 600; }
:deep(.run-row) { cursor: pointer; }
.run-sub { font-size: 13px; }
.run-speed { font-size: 12.5px; color: var(--ph-accent); }
.row-actions { display: inline-flex; align-items: center; gap: 4px; }
.row-actions .el-button + .el-button { margin-left: 0; }
.group-files { padding: 4px 0 8px; }
.group-files-title { padding: 4px 24px 6px; font-size: 13px; font-weight: 600; color: var(--ph-text-2); }
.file-progress-table { margin: 0 24px 8px; width: calc(100vw - 320px); max-width: calc(100% - 48px); }
.file-name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.load-more { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 12px; font-size: 13.5px; }
</style>
