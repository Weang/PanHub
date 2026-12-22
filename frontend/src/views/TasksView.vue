<template>
  <div>
    <PageHeader title="任务中心" description="所有耗时操作都在任务队列中执行，任务持久化保存，应用重启后会自动恢复。">
      <template #actions>
        <el-button @click="cleanup">
          <el-icon><Delete /></el-icon>
          <span>清理历史任务</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad">
      <div class="filter-row">
        <div class="status-tabs">
          <button
            v-for="tab in statusTabs"
            :key="tab.key"
            type="button"
            class="status-tab"
            :class="{ 'is-active': status === tab.key }"
            @click="switchStatus(tab.key)"
          >
            {{ tab.label }}
          </button>
        </div>
        <span class="ph-muted" style="font-size: 14.5px">共 {{ total }} 条</span>
        <div class="ph-spacer" />
        <el-input
          v-model="searchInput"
          clearable
          class="search-input"
          placeholder="搜索任务标题 / 影视名称"
          @input="onSearchInput"
          @clear="onSearchInput('')"
        />
        <el-select
          :model-value="type"
          placeholder="全部类型"
          clearable
          class="type-select"
          @update:model-value="switchType"
        >
          <el-option label="全部类型" value="" />
          <el-option v-for="item in types" :key="item.value" :label="item.label" :value="item.value" />
        </el-select>
      </div>
    </div>

    <div class="ph-card" style="margin-top: 14px">
      <el-table class="task-table" v-loading="loading" :data="tasks" row-key="id" size="small" @row-click="openDetail">
        <el-table-column label="任务" min-width="200">
          <template #default="{ row }">
            <div class="task-name">{{ row.typeLabel }}<template v-if="row.title"> · {{ row.title }}</template></div>
            <div class="task-step">{{ row.currentStep || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }"><TaskStatusTag :status="row.status" /></template>
        </el-table-column>
        <el-table-column label="进度" width="170">
          <template #default="{ row }">
            <el-progress
              :percentage="row.progress"
              :status="row.status === 'failed' ? 'exception' : row.status === 'completed' ? 'success' : undefined"
              :stroke-width="6"
            />
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="150">
          <template #default="{ row }"><span class="ph-muted">{{ formatDateTime(row.createdAt) }}</span></template>
        </el-table-column>
        <el-table-column label="耗时" width="90">
          <template #default="{ row }">{{ duration(row) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="170" align="right">
          <template #default="{ row }">
            <el-button size="small" text type="primary" @click.stop="openDetail(row)">详情</el-button>
            <el-button
              v-if="['failed', 'cancelled'].includes(row.status)"
              size="small"
              text
              type="primary"
              @click.stop="retry(row)"
            >
              重试
            </el-button>
            <el-button
              v-if="['pending', 'running', 'searching', 'filtering', 'transferring', 'organizing', 'syncing'].includes(row.status)"
              size="small"
              text
              type="danger"
              @click.stop="cancel(row)"
            >
              取消
            </el-button>
          </template>
        </el-table-column>
        <template #empty>
          <EmptyState :icon="Tickets" title="暂无任务" description="同步媒体库、补缺失集等操作都会生成任务记录。" />
        </template>
      </el-table>

      <div v-if="tasks.length" class="load-more">
        <span v-if="loadingMore" class="ph-muted">加载中…</span>
        <span v-else-if="hasMore" class="ph-muted">继续下滑加载更多</span>
        <span v-else class="ph-muted">已加载全部 {{ total }} 条</span>
      </div>
    </div>

    <el-drawer
      v-model="drawerVisible"
      :title="activeTask ? (activeTask.title ? `${activeTask.typeLabel} · ${activeTask.title}` : activeTask.typeLabel) : '任务详情'"
      size="min(620px, 94vw)"
    >
      <template v-if="activeTask">
        <div class="ph-row wrap" style="gap: 8px">
          <TaskStatusTag :status="activeTask.status" />
        </div>

        <div style="margin: 16px 0 6px">
          <el-progress
            :percentage="activeTask.progress"
            :status="activeTask.status === 'failed' ? 'exception' : activeTask.status === 'completed' ? 'success' : undefined"
          />
        </div>
        <div class="ph-muted" style="font-size: 14.5px">{{ activeTask.currentStep || '—' }}</div>

        <div v-if="activeTask.error" class="error-box">{{ activeTask.error }}</div>
        <div v-if="activeTask.result?.message" class="result-box">{{ activeTask.result.message }}</div>
        <TransferDetailTable :details="activeTask.result?.organizeDetails || []" />

        <div class="ph-divider" />
        <div class="kv">
          <div><span>创建</span><b>{{ formatDateTime(activeTask.createdAt) }}</b></div>
          <div><span>开始</span><b>{{ formatDateTime(activeTask.startedAt) }}</b></div>
          <div><span>结束</span><b>{{ formatDateTime(activeTask.finishedAt) }}</b></div>
          <div><span>耗时</span><b>{{ duration(activeTask) }}</b></div>
        </div>

        <div class="ph-divider" />
        <TaskLogPanel :logs="logs" />

        <div class="ph-row" style="margin-top: 16px; gap: 8px">
          <el-button
            v-if="['failed', 'cancelled'].includes(activeTask.status)"
            type="primary"
            @click="retry(activeTask)"
          >
            重新执行
          </el-button>
          <el-button
            v-if="['pending', 'running', 'searching', 'filtering', 'transferring', 'organizing', 'syncing'].includes(activeTask.status)"
            type="danger"
            plain
            @click="cancel(activeTask)"
          >
            取消任务
          </el-button>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Delete, Tickets } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import TaskStatusTag from '../components/TaskStatusTag.vue';
import EmptyState from '../components/EmptyState.vue';
import TransferDetailTable from '../components/TransferDetailTable.vue';
import TaskLogPanel from '../components/TaskLogPanel.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { formatDateTime, linkifyLog } from '../utils/format.js';
import { useInfiniteScroll } from '../composables/useInfiniteScroll.js';
import { skipNextScroll } from '../router/index.js';
import { buildTaskQuery, parseTaskQuery, sameTaskQuery } from '../utils/taskQuery.js';

const route = useRoute();
const router = useRouter();
const initialQuery = parseTaskQuery(route.query);

const statusTabs = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '执行中' },
  { key: 'pending', label: '待处理' },
  { key: 'completed', label: '已完成' },
  { key: 'failed', label: '失败' },
  { key: 'cancelled', label: '已取消' },
];

const status = ref(initialQuery.status);
const type = ref(initialQuery.type);
const q = ref(initialQuery.q);
const searchInput = ref(initialQuery.q);
const tasks = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const loading = ref(true);
const loadingMore = ref(false);
const types = ref([]);
const drawerVisible = ref(false);
const activeTask = ref(null);
const logs = ref([]);

function duration(task) {
  if (!task?.startedAt) return '—';
  const end = task.finishedAt ? new Date(task.finishedAt).getTime() : Date.now();
  const start = new Date(task.startedAt).getTime();
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function currentState() {
  return { status: status.value, type: type.value, q: q.value, page: page.value };
}

/** 状态/类型/搜索/页码写入 URL；仅在真的变化时 replace，避免与前进后退互相触发 */
function syncQuery() {
  const query = buildTaskQuery(currentState());
  const target = router.resolve({ path: '/tasks', query }).fullPath;
  if (target !== route.fullPath) {
    skipNextScroll();
    router.replace({ path: '/tasks', query });
  }
}

/** 只比较表格真正展示的字段，数据无变化时不替换数组，避免无意义的整表重渲染 */
function tasksDigest(list) {
  return JSON.stringify(
    list.map((task) => [
      task.id,
      task.typeLabel,
      task.title,
      task.status,
      task.progress,
      task.currentStep,
      task.createdAt,
      task.startedAt,
      task.finishedAt,
      task.error,
    ]),
  );
}
let tasksDigestValue = '';
let silentRefreshing = false;

function buildTaskParams(pageNumber) {
  return {
    status: status.value,
    type: type.value || undefined,
    q: q.value || undefined,
    page: pageNumber,
    pageSize: pageSize.value,
  };
}

async function fetchPage(pageNumber, { append = false } = {}) {
  const document = await api.tasks.list(buildTaskParams(pageNumber));
  if (append) {
    const seen = new Set(tasks.value.map((task) => task.id));
    const next = [...tasks.value];
    for (const task of document.items) if (!seen.has(task.id)) next.push(task);
    tasks.value = next;
    tasksDigestValue = tasksDigest(next);
  } else {
    tasks.value = document.items;
    tasksDigestValue = tasksDigest(document.items);
  }
  total.value = document.total;
}

/** 静默刷新：不显示 loading 遮罩、不清空列表，逐页取回后整体替换并做内容摘要去重 */
async function silentReload() {
  if (loading.value || loadingMore.value || silentRefreshing) return;
  silentRefreshing = true;
  try {
    const targetPage = Math.max(Number(page.value) || 1, 1);
    const collected = [];
    const seen = new Set();
    let nextTotal = total.value;
    for (let current = 1; current <= targetPage; current += 1) {
      const document = await api.tasks.list(buildTaskParams(current));
      for (const task of document.items) {
        if (seen.has(task.id)) continue;
        seen.add(task.id);
        collected.push(task);
      }
      nextTotal = document.total;
      if (document.items.length < pageSize.value) break;
    }
    total.value = nextTotal;
    if (tasksDigest(collected) !== tasksDigestValue) {
      tasksDigestValue = tasksDigest(collected);
      tasks.value = collected;
    }
  } catch {
    // 静默刷新失败不打扰用户，等下一次事件再试
  } finally {
    silentRefreshing = false;
  }
}

async function load({ silent = false, append = false } = {}) {
  if (append) {
    if (loading.value || loadingMore.value) return;
    loadingMore.value = true;
    try {
      await fetchPage(page.value + 1, { append: true });
      page.value += 1;
      syncQuery();
    } catch (error) {
      if (!silent) ElMessage.error(error.message);
    } finally {
      loadingMore.value = false;
    }
    return;
  }
  if (silent) {
    await silentReload();
    return;
  }
  loading.value = true;
  try {
    // 从 URL 恢复深页码时，逐页补齐到目标页，才能定位到原来的列表位置
    const targetPage = Math.max(Number(page.value) || 1, 1);
    let loaded = 0;
    for (let current = 1; current <= targetPage; current += 1) {
      try {
        await fetchPage(current, { append: current > 1 });
        loaded = current;
      } catch (error) {
        page.value = Math.max(loaded, 1);
        syncQuery();
        throw error;
      }
    }
    syncQuery();
  } catch (error) {
    if (!silent) ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

const hasMore = computed(() => tasks.value.length < total.value);

function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  load({ append: true });
}

useInfiniteScroll({
  loading: computed(() => loading.value || loadingMore.value),
  hasMore,
  onLoadMore: loadMore,
});

function switchStatus(key) {
  status.value = key;
  page.value = 1;
  syncQuery();
  load();
}

function switchType(value) {
  type.value = value;
  page.value = 1;
  syncQuery();
  load();
}

let searchTimer = null;
function onSearchInput(value) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const next = String(value ?? '').trim();
    if (next === q.value) return;
    q.value = next;
    page.value = 1;
    syncQuery();
    load();
  }, 300);
}

/** 执行日志时间按本地时区显示 HH:mm:ss（后端存 UTC，直接 slice 会差 8 小时） */
function formatLogTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function openDetail(row) {
  drawerVisible.value = true;
  await refreshDetail(row.id);
}

async function refreshDetail(id) {
  try {
    const detail = await api.tasks.detail(id);
    activeTask.value = detail.task;
    logs.value = detail.logs;
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function retry(task) {
  try {
    await api.tasks.retry(task.id);
    ElMessage.success('任务已重新排队');
    await load({ silent: true });
    if (activeTask.value?.id === task.id) await refreshDetail(task.id);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function cancel(task) {
  try {
    await ElMessageBox.confirm('取消后任务会立即停止后续步骤，已完成的写入会保留。是否继续？', '取消任务', {
      type: 'warning',
      confirmButtonText: '取消任务',
      cancelButtonText: '继续执行',
    });
  } catch {
    return;
  }
  try {
    await api.tasks.cancel(task.id);
    ElMessage.success('已请求取消');
    await load({ silent: true });
    if (activeTask.value?.id === task.id) await refreshDetail(task.id);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function cleanup() {
  try {
    await ElMessageBox.confirm('将删除所有已完成、失败和已取消的任务记录（不影响业务数据）。', '清理历史任务', {
      type: 'warning',
      confirmButtonText: '清理',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    const result = await api.tasks.cleanup({ all: true });
    ElMessage.success(`已清理 ${result.removed} 条任务`);
    load();
  } catch (error) {
    ElMessage.error(error.message);
  }
}

let unsubscribe = null;
let timer = null;
/** 活跃任务高频上报进度时放慢刷新频率，终态变更时快速刷新 */
function scheduleRefresh(delay = 1000) {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    load({ silent: true });
    if (drawerVisible.value && activeTask.value) refreshDetail(activeTask.value.id);
  }, delay);
}

// 浏览器前进/后退：以 URL 为准恢复筛选与页码
watch(() => route.query, (query) => {
  const next = parseTaskQuery(query);
  if (sameTaskQuery(next, currentState())) return;
  status.value = next.status;
  type.value = next.type;
  q.value = next.q;
  searchInput.value = next.q;
  page.value = next.page;
  load();
});

onMounted(async () => {
  syncQuery();
  load();
  try {
    types.value = await api.tasks.types();
  } catch {
    types.value = [];
  }
  unsubscribe = onServerEvent((eventType, data) => {
    if (eventType !== 'task.created' && eventType !== 'task.updated') return;
    const finalStatuses = ['completed', 'failed', 'cancelled'];
    const active = data && typeof data === 'object' && data.status && !finalStatuses.includes(data.status);
    scheduleRefresh(active ? 1000 : 300);
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
  if (searchTimer) clearTimeout(searchTimer);
});
</script>

<style scoped>
.task-table :deep(.el-table__body td.el-table__cell) {
  padding: 13px 0;
  vertical-align: top;
}
.task-table :deep(.el-table__body td.el-table__cell .cell) {
  line-height: 1.5;
}
/* 首列与顶部筛选标签「全部」按钮左边缘对齐（卡片 pad 20 + tabs pad 3 + 边框 1 = 24，减去原 8px 内边距 → 23px） */
.task-table :deep(.el-table__header th.el-table__cell:first-child .cell),
.task-table :deep(.el-table__body td.el-table__cell:first-child .cell) {
  padding-left: 23px;
}
.task-table :deep(.el-table__body td.el-table__cell:not(:first-child) .cell) {
  padding-top: 1px;
}
.task-table :deep(.el-table__header th.el-table__cell) {
  padding: 11px 0;
}
.task-name {
  font-weight: 600;
  line-height: 1.5;
}
.task-step {
  font-size: 14.5px;
  color: var(--ph-text-3);
  line-height: 1.5;
  margin-top: 2px;
}
.filter-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.type-select {
  width: 150px;
  flex: none;
}
.search-input {
  width: 220px;
  flex: none;
}
@media (max-width: 700px) {
  .search-input { width: 100%; }
}
.status-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--ph-panel-3);
  flex-wrap: wrap;
}
.status-tab {
  border: none;
  background: transparent;
  color: var(--ph-text-2);
  font-size: 14.5px;
  padding: 6px 13px;
  border-radius: 7px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.status-tab:hover {
  color: var(--ph-text);
}
.status-tab.is-active {
  background: var(--ph-panel);
  color: var(--ph-accent);
  font-weight: 600;
  box-shadow: var(--ph-shadow-sm);
}
.load-more {
  display: flex;
  justify-content: center;
  padding: 14px 16px;
  font-size: 14.5px;
}
.kv {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 16px;
  font-size: 14.5px;
}
.kv span {
  color: var(--ph-text-3);
  margin-right: 8px;
}
.error-box {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
  font-size: 14.5px;
  line-height: 1.6;
  word-break: break-word;
}
.result-box {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--ph-warn-soft, var(--ph-panel-2));
  color: var(--ph-warn, var(--ph-text-2));
  font-size: 14.5px;
  line-height: 1.6;
  word-break: break-word;
}
.log-box {
  background: var(--ph-panel-2);
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  padding: 10px 12px;
  max-height: 280px;
  overflow: auto;
  font-family: var(--ph-mono);
  font-size: 14.5px;
  line-height: 1.7;
}
.log-line {
  display: flex;
  gap: 8px;
  color: var(--ph-text-2);
}
.log-line.error {
  color: var(--ph-danger);
}
.log-line.warn {
  color: var(--ph-warn);
}
.log-time {
  color: var(--ph-text-3);
  flex: none;
}
.log-msg {
  word-break: break-word;
}
.log-link { color: var(--ph-accent); text-decoration: underline; }
</style>
