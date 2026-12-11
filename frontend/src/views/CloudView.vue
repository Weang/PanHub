<template>
  <div>
    <PageHeader title="网盘管理" description="夸克网盘账号状态、目录浏览、转存记录与 STRM 整理结果。">
      <template #actions>
        <el-button size="small" :loading="syncing" :icon="Refresh" @click="syncAccount">重新检测账号</el-button>
        <router-link to="/settings">
          <el-button size="small" :icon="Setting">设置</el-button>
        </router-link>
      </template>
    </PageHeader>

    <div v-if="!accountConfigured" class="ph-card pad notice-block">
      <el-icon :size="18"><InfoFilled /></el-icon>
      <div>
        <strong>还没有配置夸克网盘 Cookie</strong>
        <p class="ph-muted">
          在浏览器登录 <code>pan.quark.cn</code> 后，从开发者工具复制完整 Cookie 填入系统设置。
          凭据会用本地密钥 AES-256-GCM 加密存储，日志里不会出现原文。
        </p>
        <router-link to="/settings"><el-button size="small" type="primary">去配置</el-button></router-link>
      </div>
    </div>

    <template v-else>
      <div class="ph-grid cols-3" style="margin-bottom: 14px">
        <section class="ph-card pad">
          <div class="account-head">
            <div class="avatar">{{ (account?.nickname || '夸')[0] }}</div>
            <div style="min-width: 0">
              <div class="account-name">{{ account?.nickname || '夸克网盘' }}</div>
              <div class="ph-muted" style="font-size: 11.5px">
                {{ account?.status === 'online' ? '在线' : account?.status === 'offline' ? '登录态失效' : '状态未知' }}
                <template v-if="account?.memberType"> · {{ account.memberType }}</template>
              </div>
            </div>
            <span class="ph-spacer" />
            <span class="ph-dot" :class="account?.status === 'online' ? 'online' : 'offline'" />
          </div>
          <div class="quota">
            <div class="quota-bar"><span :style="{ width: quotaPercent + '%' }" /></div>
            <div class="quota-text">
              已用 {{ account?.quotaUsed ? formatBytes(account.quotaUsed) : '未知' }}
              / {{ account?.quotaTotal ? formatBytes(account.quotaTotal) : '未知' }}
            </div>
          </div>
          <div v-if="account?.statusMessage" class="ph-muted" style="font-size: 11.5px; margin-top: 6px">
            {{ account.statusMessage }}
          </div>
        </section>

        <section class="ph-card pad">
          <div class="ph-card-title" style="margin-bottom: 10px">转存任务</div>
          <div class="mini-grid">
            <div><b>{{ transferStats.total }}</b><span>累计</span></div>
            <div><b>{{ transferStats.completed }}</b><span>成功</span></div>
            <div><b class="danger-text">{{ transferStats.failed }}</b><span>失败</span></div>
            <div><b>{{ transferStats.active }}</b><span>进行中</span></div>
          </div>
          <div class="ph-muted" style="font-size: 11.5px; margin-top: 10px">
            已转存 {{ formatBytes(transferStats.totalBytes) }}
          </div>
        </section>

        <section class="ph-card pad">
          <div class="ph-card-title" style="margin-bottom: 10px">STRM 整理</div>
          <div class="mini-grid">
            <div><b>{{ strmStats.generated }}</b><span>已生成</span></div>
            <div><b>{{ strmStats.updated }}</b><span>已更新</span></div>
            <div><b class="danger-text">{{ strmStats.failed }}</b><span>失败</span></div>
            <div><b>{{ strmStats.total }}</b><span>记录</span></div>
          </div>
          <div class="ph-row" style="margin-top: 10px; gap: 8px">
            <el-button size="small" :loading="organizing" @click="generateStrm">整理已转存文件</el-button>
          </div>
        </section>
      </div>

      <div class="ph-card" style="margin-bottom: 14px">
        <div class="ph-card-head">
          <span class="ph-card-title"><el-icon><Folder /></el-icon> 网盘目录</span>
          <span class="ph-muted" style="font-size: 11.5px">只列出目录，用于确认转存目标位置</span>
        </div>
        <div class="ph-card-body">
          <div class="breadcrumb">
            <button type="button" class="crumb" @click="loadDir('0', [])">根目录</button>
            <template v-for="(node, index) in crumbs" :key="node.fid">
              <span class="sep">/</span>
              <button type="button" class="crumb" @click="loadDir(node.fid, crumbs.slice(0, index + 1))">
                {{ node.name }}
              </button>
            </template>
          </div>
          <div v-if="dirLoading" class="ph-muted" style="padding: 12px 0">加载中…</div>
          <div v-else-if="!dirItems.length" class="ph-muted" style="padding: 12px 0">
            该目录下没有子目录。
          </div>
          <div v-else class="dir-list">
            <button
              v-for="item in dirItems"
              :key="item.fid"
              type="button"
              class="dir-item"
              @click="loadDir(item.fid, [...crumbs, { fid: item.fid, name: item.name }])"
            >
              <el-icon><Folder /></el-icon>
              <span>{{ item.name }}</span>
              <el-icon class="arrow"><ArrowRight /></el-icon>
            </button>
          </div>
          <div class="dir-hint">
            当前路径：<code>{{ currentPath }}</code>
            <el-button size="small" link type="primary" @click="setAsTarget">设为默认转存目录</el-button>
          </div>
        </div>
      </div>

      <div class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title"><el-icon><Tickets /></el-icon> 转存记录</span>
          <div class="ph-row" style="gap: 8px">
            <el-select v-model="statusFilter" size="small" style="width: 120px" @change="loadTransfers">
              <el-option label="全部状态" value="" />
              <el-option label="已完成" value="completed" />
              <el-option label="失败" value="failed" />
              <el-option label="进行中" value="running" />
              <el-option label="待执行" value="pending" />
            </el-select>
            <el-button size="small" :icon="Refresh" @click="loadTransfers">刷新</el-button>
          </div>
        </div>
        <div class="ph-card-body" style="padding: 0">
          <el-table :data="transfers" style="width: 100%" :empty-text="transfersLoading ? '加载中…' : '还没有转存记录'">
            <el-table-column label="资源" min-width="220">
              <template #default="{ row }">
                <div class="cell-title" @click="openDetail(row)">{{ row.shareTitle || row.resourceTitle || row.shareId }}</div>
                <div class="ph-muted cell-sub">
                  {{ row.sharePath || row.resourceCloudType || '夸克' }} → {{ row.targetPath || '-' }}
                </div>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }">
                <TaskStatusTag :status="row.status" />
              </template>
            </el-table-column>
            <el-table-column label="文件" width="90">
              <template #default="{ row }">
                <span class="ph-mono">{{ row.fileTotal || row.fileCount || 0 }}</span>
              </template>
            </el-table-column>
            <el-table-column label="大小" width="100">
              <template #default="{ row }">{{ row.totalBytes ? formatBytes(row.totalBytes) : '未知' }}</template>
            </el-table-column>
            <el-table-column label="时间" width="150">
              <template #default="{ row }">{{ row.finishedAt ? fromNow(row.finishedAt) : fromNow(row.createdAt) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="150" align="right">
              <template #default="{ row }">
                <el-button size="small" link @click="openDetail(row)">详情</el-button>
                <el-button v-if="row.status === 'failed'" size="small" link type="primary" @click="retry(row)">重试</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>
    </template>

    <el-drawer v-model="detailVisible" title="转存详情" size="520px">
      <div v-if="detail">
        <div class="ph-row" style="gap: 8px; flex-wrap: wrap">
          <TaskStatusTag :status="detail.status" />
          <span class="ph-chip">{{ detail.shareTitle || detail.shareId }}</span>
          <span class="ph-chip">{{ detail.fileCount || 0 }} 个视频</span>
          <span class="ph-chip">{{ detail.totalBytes ? formatBytes(detail.totalBytes) : '大小未知' }}</span>
        </div>
        <div class="detail-line"><span>分享链接</span><code>{{ detail.shareUrl }}</code></div>
        <div class="detail-line"><span>分享内路径</span><code>{{ detail.sharePath || '根目录' }}</code></div>
        <div class="detail-line"><span>目标目录</span><code>{{ detail.targetPath }}</code></div>
        <div v-if="detail.error" class="detail-line"><span>错误</span><span class="danger-text">{{ detail.error }}</span></div>

        <div class="detail-title">真实文件清单</div>
        <div v-if="!(detail.files || []).length" class="ph-muted" style="font-size: 12px">
          没有记录到文件。若转存被跳过（目标目录已存在同名内容），这里会为空。
        </div>
        <div v-else class="file-list">
          <div v-for="file in detail.files" :key="file.id" class="file-row">
            <el-icon :size="13"><VideoPlay /></el-icon>
            <div class="file-main">
              <div class="file-name">{{ file.name }}</div>
              <div class="ph-muted file-path">{{ file.path }}</div>
            </div>
            <span class="file-size">{{ file.size ? formatBytes(file.size) : '未知' }}</span>
          </div>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ArrowRight,
  Folder,
  InfoFilled,
  Refresh,
  Setting,
  Tickets,
  VideoPlay,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import TaskStatusTag from '../components/TaskStatusTag.vue';
import { api } from '../api/index.js';
import { formatBytes, fromNow } from '../utils/format.js';

const accounts = ref([]);
const accountConfigured = ref(false);
const syncing = ref(false);
const organizing = ref(false);

const transferStats = ref({ total: 0, completed: 0, failed: 0, active: 0, totalBytes: 0 });
const strmStats = ref({ total: 0, generated: 0, updated: 0, failed: 0 });
const transfers = ref([]);
const transfersLoading = ref(false);
const statusFilter = ref('');

const dirItems = ref([]);
const dirLoading = ref(false);
const crumbs = ref([]);

const detailVisible = ref(false);
const detail = ref(null);

const account = computed(() => accounts.value[0] || null);
const quotaPercent = computed(() => {
  const total = account.value?.quotaTotal;
  const used = account.value?.quotaUsed;
  if (!total || !used) return 0;
  return Math.min(100, Math.round((used / total) * 100));
});
const currentPath = computed(() =>
  crumbs.value.length ? `/${crumbs.value.map((item) => item.name).join('/')}` : '/',
);

async function loadAccounts() {
  try {
    const list = await api.cloud.accounts();
    accounts.value = list || [];
    accountConfigured.value = Boolean(account.value?.configured);
    if (accountConfigured.value && account.value?.status !== 'online') {
      await syncAccount({ silent: true });
    }
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function syncAccount({ silent = false } = {}) {
  syncing.value = true;
  try {
    const result = await api.cloud.sync({});
    accounts.value = [result.account];
    accountConfigured.value = true;
    if (!silent) {
      ElMessage.success(`账号在线：${result.profile?.nickname || '夸克网盘'}`);
    }
  } catch (error) {
    ElMessage.error(error.message);
    await loadAccountsQuiet();
  } finally {
    syncing.value = false;
  }
}

async function loadAccountsQuiet() {
  try {
    const list = await api.cloud.accounts();
    accounts.value = list || [];
    accountConfigured.value = Boolean(account.value?.configured);
  } catch {
    // 静默失败，界面已有错误提示
  }
}

async function loadStats() {
  try {
    const [t, s] = await Promise.all([api.transfers.stats(), api.organizer.stats()]);
    transferStats.value = t;
    strmStats.value = s;
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function loadTransfers() {
  transfersLoading.value = true;
  try {
    const result = await api.transfers.list({
      status: statusFilter.value || undefined,
      pageSize: 20,
    });
    transfers.value = result.items || [];
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    transfersLoading.value = false;
  }
}

async function loadDir(pdirFid, stack) {
  dirLoading.value = true;
  crumbs.value = stack;
  try {
    const result = await api.cloud.browse({ pdirFid, pageSize: 100 });
    dirItems.value = result.items || [];
  } catch (error) {
    ElMessage.error(error.message);
    dirItems.value = [];
  } finally {
    dirLoading.value = false;
  }
}

async function setAsTarget() {
  try {
    const path = currentPath.value;
    await ElMessageBox.confirm(`把默认转存目录设置为「${path}」？`, '确认', {
      confirmButtonText: '设置',
      cancelButtonText: '取消',
    });
    await api.settings.update({ 'quark.targetPath': path });
    ElMessage.success(`默认转存目录已设为 ${path}`);
  } catch (error) {
    if (error !== 'cancel') ElMessage.error(error.message || '设置失败');
  }
}

async function openDetail(row) {
  detailVisible.value = true;
  detail.value = null;
  try {
    detail.value = await api.transfers.detail(row.id);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function retry(row) {
  try {
    await api.transfers.retry(row.id);
    ElMessage.success('已重新排队，可在任务中心查看进度');
    await loadTransfers();
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function generateStrm() {
  organizing.value = true;
  try {
    await api.organizer.strm({});
    ElMessage.success('已排队整理，完成后可在任务中心与 STRM 统计中查看');
    await loadStats();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    organizing.value = false;
  }
}

onMounted(async () => {
  await loadAccounts();
  await Promise.all([loadStats(), loadTransfers(), loadDir('0', [])]);
});
</script>

<style scoped>
.notice-block {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  font-size: 13px;
}
.notice-block p {
  margin: 6px 0 10px;
  font-size: 12.5px;
  line-height: 1.7;
}
.notice-block code,
.dir-hint code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-2);
  padding: 1px 5px;
  border-radius: 4px;
}
.account-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--ph-accent-soft);
  color: var(--ph-accent);
  font-weight: 700;
  flex: none;
}
.account-name {
  font-size: 13.5px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quota {
  margin-top: 12px;
}
.quota-bar {
  height: 6px;
  border-radius: 4px;
  background: var(--ph-panel-2);
  overflow: hidden;
}
.quota-bar span {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--ph-accent), var(--ph-accent-2, #7c9cff));
  transition: width 0.3s ease;
}
.quota-text {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--ph-text-3);
}
.mini-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.mini-grid > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mini-grid b {
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.mini-grid span {
  font-size: 11px;
  color: var(--ph-text-3);
}
.danger-text {
  color: var(--ph-danger);
}
.breadcrumb {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.crumb {
  border: none;
  background: transparent;
  color: var(--ph-accent);
  font-size: 12.5px;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
}
.crumb:hover {
  background: var(--ph-accent-soft);
}
.sep {
  color: var(--ph-text-3);
  font-size: 12px;
}
.dir-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 8px;
}
.dir-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--ph-border);
  border-radius: 8px;
  background: var(--ph-panel);
  color: var(--ph-text);
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
  transition: all 0.15s ease;
}
.dir-item:hover {
  border-color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.dir-item span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dir-item .arrow {
  color: var(--ph-text-3);
  font-size: 12px;
}
.dir-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--ph-border);
  font-size: 12px;
  color: var(--ph-text-3);
}
.cell-title {
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cell-title:hover {
  color: var(--ph-accent);
}
.cell-sub {
  font-size: 11px;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail-line {
  display: flex;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--ph-border);
  font-size: 12.5px;
}
.detail-line > span:first-child {
  width: 84px;
  flex: none;
  color: var(--ph-text-3);
}
.detail-line code {
  font-family: var(--ph-mono);
  font-size: 11.5px;
  word-break: break-all;
}
.detail-title {
  margin: 16px 0 8px;
  font-size: 13px;
  font-weight: 650;
}
.file-list {
  border: 1px solid var(--ph-border);
  border-radius: 8px;
  overflow: hidden;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--ph-border);
  font-size: 12px;
}
.file-row:last-child {
  border-bottom: none;
}
.file-main {
  flex: 1;
  min-width: 0;
}
.file-name {
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-path {
  font-size: 10.5px;
  font-family: var(--ph-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-size {
  flex: none;
  font-size: 11px;
  color: var(--ph-text-3);
}
</style>
