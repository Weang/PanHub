<template>
  <div>
    <PageHeader title="下载管理" description="查看「添加入库」时勾选下载到本地的记录。入库任务整理完成后，下载由独立任务在后台执行，可在此查看进度。">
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
          @click="activeTab = tab.key"
        >{{ tab.label }}</button>
      </div>
      <span class="ph-muted" style="font-size: 14.5px">共 {{ total }} 条下载记录</span>
    </div>

    <div class="ph-card" style="margin-top: 14px">
      <el-table
        v-loading="loading"
        :data="visibleRuns"
        size="small"
        row-key="id"
        :expand-row-keys="expandedKeys"
        :row-class-name="runRowClass"
        @row-click="onRowClick"
        @expand-change="onExpandChange"
      >
        <el-table-column type="expand">
          <template #default="{ row }">
            <div class="file-progress-title">文件下载进度（{{ (row.fileStates || []).length }}）</div>
            <el-table :data="row.fileStates || []" size="small" class="file-progress-table" row-key="fid">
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
                    v-if="canPauseFile(row, file)"
                    size="small"
                    plain
                    :loading="fileActionKey === `${row.id}:${file.fid}`"
                    @click.stop="pauseFile(row, file)"
                  >暂停</el-button>
                  <el-button
                    v-else-if="canResumeFile(row, file)"
                    size="small"
                    type="primary"
                    plain
                    :loading="fileActionKey === `${row.id}:${file.fid}`"
                    @click.stop="resumeFile(row, file)"
                  >继续</el-button>
                  <span v-else class="ph-muted">—</span>
                </template>
              </el-table-column>
            </el-table>
          </template>
        </el-table-column>
        <el-table-column label="影视" min-width="200">
          <template #default="{ row }">
            <div class="run-title">{{ row.title || `TMDB ${row.tmdbId}` }}</div>
            <div class="ph-muted run-sub">{{ row.type === 'series' ? '电视剧' : '电影' }}<template v-if="row.year"> · {{ row.year }}</template></div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="statusTag(row.status)" size="small" effect="light">{{ statusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="下载进度" width="120" align="center">
          <template #default="{ row }">{{ row.downloadedFiles ?? 0 }} / {{ row.totalFiles ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="下载速度" width="110" align="center">
          <template #default="{ row }">
            <span v-if="row.status === 'running'" class="run-speed">{{ speedText(row) }}</span>
            <span v-else class="ph-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="删除网盘文件" width="120" align="center">
          <template #default="{ row }">{{ row.deletedCloudFiles ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="本地目录" min-width="200">
          <template #default="{ row }"><span class="ph-muted">{{ row.localDir || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="创建时间" width="160">
          <template #default="{ row }"><span class="ph-muted">{{ formatDateTime(row.createdAt) }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="150" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="['pending', 'running'].includes(row.status)"
                size="small"
                plain
                :loading="rowActionId === row.id && rowActionType === 'pause'"
                @click.stop="pauseRun(row)"
              >暂停</el-button>
              <el-button
                v-else-if="row.status === 'paused'"
                type="primary"
                size="small"
                plain
                :loading="rowActionId === row.id && rowActionType === 'resume'"
                @click.stop="resumeRun(row)"
              >继续</el-button>
              <el-button
                v-if="['pending', 'running', 'paused'].includes(row.status)"
                type="danger"
                size="small"
                plain
                :loading="cancellingId === row.id"
                @click.stop="cancelRun(row)"
              >取消</el-button>
              <el-button
                v-else-if="row.status === 'cancelled'"
                type="danger"
                size="small"
                plain
                :loading="deletingId === row.id"
                @click.stop="deleteRun(row)"
              >删除</el-button>
              <span v-else class="ph-muted">—</span>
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

      <div v-if="runs.length" class="load-more">
        <span v-if="loadingMore" class="ph-muted">加载中…</span>
        <span v-else-if="hasMore" class="ph-muted">还有更多记录，点击加载更多</span>
        <span v-else class="ph-muted">已加载全部 {{ total }} 条</span>
        <el-button v-if="hasMore && !loadingMore" size="small" text type="primary" @click="loadMore">加载更多</el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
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
const runs = ref([]);
const cancellingId = ref(null);
const deletingId = ref(null);
const rowActionId = ref(null);
const rowActionType = ref('');
const fileActionKey = ref('');
const expandedKeys = ref([]);
const total = ref(0);
const page = ref(1);
const loading = ref(true);
const loadingMore = ref(false);
const hasMore = ref(false);
const pageSize = 50;

const visibleRuns = computed(() => {
  if (activeTab.value === 'active') return runs.value.filter((item) => ['pending', 'running', 'paused'].includes(item.status));
  if (activeTab.value === 'completed') return runs.value.filter((item) => item.status === 'completed' || item.status === 'partial');
  if (activeTab.value === 'failed') return runs.value.filter((item) => item.status === 'failed');
  return runs.value;
});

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

function canPauseFile(run, file) {
  return ['pending', 'running'].includes(run.status) && ['pending', 'downloading'].includes(file.status);
}

function canResumeFile(run, file) {
  return file.status === 'paused'
    && (run.status === 'paused' || ['pending', 'running'].includes(run.status));
}

function filePercent(file) {
  if (!file.total) return 0;
  return Math.min(100, Math.round((file.received / file.total) * 100));
}

function speedText(row) {
  const speed = Number(row.speedBps) || 0;
  if (speed <= 0) return '测速中…';
  return `${formatBytes(speed)}/s`;
}

async function cancelRun(row) {
  try {
    await ElMessageBox.confirm(
      `取消后「${row.title || `TMDB ${row.tmdbId}`}」的下载会停止，本地已下载文件将被清理，并撤销这次入库。确定继续吗？`,
      '取消下载',
      { type: 'warning', confirmButtonText: '确定取消', cancelButtonText: '返回' },
    );
  } catch {
    return;
  }
  cancellingId.value = row.id;
  try {
    const result = await api.downloads.cancel(row.id);
    const updated = result?.data || result;
    const idx = runs.value.findIndex((item) => item.id === row.id);
    if (idx >= 0) runs.value[idx] = { ...runs.value[idx], ...updated };
    ElMessage.success('已取消下载并撤销入库');
  } catch (error) {
    ElMessage.error(error.message || '取消失败');
  } finally {
    cancellingId.value = null;
  }
}

function runRowClass({ row }) {
  return expandedKeys.value.includes(row.id) ? 'run-row is-expanded' : 'run-row';
}

function onExpandChange(row, expandedRows) {
  if (Array.isArray(expandedRows)) {
    expandedKeys.value = expandedRows.map((item) => item.id);
  } else {
    expandedKeys.value = expandedRows
      ? [...new Set([...expandedKeys.value, row.id])]
      : expandedKeys.value.filter((id) => id !== row.id);
  }
}

function onRowClick(row, column, event) {
  // 箭头本身由表格展开逻辑处理，这里只响应行其他区域的点击
  if (event?.target?.closest?.('.el-table__expand-icon')) return;
  if (expandedKeys.value.includes(row.id)) {
    expandedKeys.value = expandedKeys.value.filter((id) => id !== row.id);
  } else {
    expandedKeys.value = [...expandedKeys.value, row.id];
  }
}

// 把接口返回的最新下载记录原地同步到当前行
function applyRunUpdate(row, updated) {
  if (!updated) return;
  for (const key of ['status', 'downloadedFiles', 'deletedCloudFiles', 'message', 'error', 'speedBps', 'receivedBytes', 'totalBytes', 'finishedAt', 'updatedAt']) {
    if (updated[key] !== undefined) row[key] = updated[key];
  }
  patchFileStates(row, updated.fileStates);
}

async function pauseRun(row) {
  rowActionId.value = row.id;
  rowActionType.value = 'pause';
  try {
    const result = await api.downloads.pauseRun(row.id);
    applyRunUpdate(row, result);
    ElMessage.success('已暂停下载');
  } catch (error) {
    ElMessage.error(error.message || '暂停失败');
  } finally {
    rowActionId.value = null;
    rowActionType.value = '';
  }
}

async function resumeRun(row) {
  rowActionId.value = row.id;
  rowActionType.value = 'resume';
  try {
    const result = await api.downloads.resumeRun(row.id);
    applyRunUpdate(row, result);
    ElMessage.success('已继续下载');
  } catch (error) {
    ElMessage.error(error.message || '继续失败');
  } finally {
    rowActionId.value = null;
    rowActionType.value = '';
  }
}

async function pauseFile(run, file) {
  fileActionKey.value = `${run.id}:${file.fid}`;
  try {
    const result = await api.downloads.pauseFile(run.id, file.fid);
    applyRunUpdate(run, result);
  } catch (error) {
    ElMessage.error(error.message || '暂停文件失败');
  } finally {
    fileActionKey.value = '';
  }
}

async function resumeFile(run, file) {
  fileActionKey.value = `${run.id}:${file.fid}`;
  try {
    const result = await api.downloads.resumeFile(run.id, file.fid);
    applyRunUpdate(run, result);
  } catch (error) {
    ElMessage.error(error.message || '继续文件失败');
  } finally {
    fileActionKey.value = '';
  }
}

async function deleteRun(row) {
  try {
    await ElMessageBox.confirm(
      `确定删除这条已取消的下载记录吗？`,
      '删除下载记录',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '返回' },
    );
  } catch {
    return;
  }
  deletingId.value = row.id;
  try {
    await api.downloads.remove(row.id);
    runs.value = runs.value.filter((item) => item.id !== row.id);
    total.value = Math.max(0, total.value - 1);
    hasMore.value = runs.value.length < total.value;
    ElMessage.success('已删除下载记录');
  } catch (error) {
    ElMessage.error(error.message || '删除失败');
  } finally {
    deletingId.value = null;
  }
}

async function load(reset = true) {
  if (reset) loading.value = true;
  else loadingMore.value = true;
  const nextPage = reset ? 1 : page.value + 1;
  try {
    const result = await api.downloads.runs({ page: nextPage, pageSize });
    const items = Array.isArray(result?.items) ? result.items : [];
    runs.value = reset ? items : [...runs.value, ...items];
    total.value = Number(result?.total) || 0;
    page.value = nextPage;
    hasMore.value = runs.value.length < total.value;
  } catch {
    if (reset) {
      runs.value = [];
      total.value = 0;
      hasMore.value = false;
    }
  } finally {
    loading.value = false;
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

function patchRuns(items) {
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const run of runs.value) {
    const next = byId.get(run.id);
    if (!next) continue;
    for (const key of ['status', 'downloadedFiles', 'deletedCloudFiles', 'message', 'error', 'speedBps', 'receivedBytes', 'totalBytes', 'finishedAt', 'updatedAt']) {
      if (next[key] !== undefined && run[key] !== next[key]) run[key] = next[key];
    }
    patchFileStates(run, next.fileStates);
  }
}

async function pollActive() {
  if (polling) return;
  const hasActive = runs.value.some((item) => ['pending', 'running'].includes(item.status));
  if (!hasActive || !runs.value.length) return;
  polling = true;
  try {
    const count = Math.min(Math.max(runs.value.length, 1), 100);
    const result = await api.downloads.runs({ page: 1, pageSize: count });
    const items = Array.isArray(result?.items) ? result.items : [];
    if (items.length) patchRuns(items);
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
.file-progress-title { padding: 6px 24px 4px; font-size: 13.5px; font-weight: 600; color: var(--ph-text-2); }
.file-progress-table { margin: 0 24px 14px; width: calc(100% - 48px); }
.file-name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.load-more { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 12px; font-size: 13.5px; }
</style>
