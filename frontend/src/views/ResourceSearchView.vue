<template>
  <div>
    <PageHeader title="搜索资源" description="跨 PanSou / 片库 / SeedHub 搜索网盘资源，按网盘筛选、预览文件、检测有效性后一键转存。">
      <template #actions>
        <el-button type="primary" plain @click="openDirectDialog">
          <el-icon><Link /></el-icon>
          <span>分享链接直接转存</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-card pad search-card">
      <div class="search-row">
        <el-input
          v-model="keyword"
          placeholder="输入影视名称、资源标题或关键词"
          size="large"
          clearable
          @keyup.enter="doSearch"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" size="large" :loading="searching" @click="doSearch">搜索</el-button>
      </div>
      <div class="hint-row ph-muted">
        搜索源由系统设置里的搜索渠道决定（PanSou / 片库 / SeedHub）；转存目录按网盘配置自动处理。
      </div>
    </div>

    <!-- 网盘 tab -->
    <div v-if="hasSearched" class="cloud-tabs">
      <button
        v-for="tab in cloudTabs"
        :key="tab.value"
        type="button"
        class="cloud-tab"
        :class="{ 'is-active': activeCloud === tab.value }"
        @click="activeCloud = tab.value"
      >
        {{ tab.label }}
        <span v-if="tab.count != null" class="tab-count">{{ tab.count }}</span>
      </button>
    </div>

    <div v-if="searching" class="ph-card pad" style="margin-top: 14px">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else-if="hasSearched">
      <div v-if="channelErrors.length" class="ph-card pad error-block">
        <el-icon><Warning /></el-icon>
        <div><b>部分搜索源失败：</b><span>{{ channelErrors.join('；') }}</span></div>
      </div>

      <div class="result-meta ph-muted">
        共 {{ filteredResources.length }} 条资源<span v-if="checking"> · 正在检测有效性 {{ checkProgress }}/{{ checkTotal }}</span>
      </div>

      <div v-if="!filteredResources.length" class="ph-card pad">
        <EmptyState :icon="Film" title="没有匹配的资源" description="换个关键词，或切换网盘标签看看。" />
      </div>

      <div v-else class="resource-list">
        <div v-for="item in filteredResources" :key="item.dedupeHash || item.id || item.shareUrl" class="resource-card ph-card">
          <div class="resource-main">
            <div class="resource-title" :title="item.title">{{ item.title }}</div>
            <div class="resource-tags">
              <span class="res-tag source" :class="sourceClass(item)">{{ sourceLabel(item) }}</span>
              <span class="res-tag cloud">{{ item.cloudTypeLabel || item.cloudType || '其他' }}</span>
              <span v-if="item.resolution" class="res-tag">{{ item.resolution }}</span>
              <span v-if="item.sizeBytes" class="res-tag">{{ formatBytes(item.sizeBytes) }}</span>
              <span v-if="item.seasonRange" class="res-tag">{{ item.seasonRange }}</span>
              <span v-if="item.episodeRange" class="res-tag">{{ item.episodeRange }}</span>
              <span v-if="item.isSeasonPack" class="res-tag">整季</span>
              <span v-if="item.accessCode" class="res-tag">码 {{ item.accessCode }}</span>
              <span class="res-tag" :class="validClass(item)">{{ validLabel(item) }}</span>
            </div>
            <div v-if="item.publishedAt" class="resource-date ph-muted">发布于 {{ formatDateTime(item.publishedAt) }}</div>
          </div>
          <div class="resource-actions">
            <el-button size="small" :loading="previewLoading[item.id]" @click="togglePreview(item)">
              {{ expanded[item.id] ? '收起预览' : '预览' }}
            </el-button>
            <el-button
              v-if="!isInvalid(item)"
              type="primary"
              size="small"
              :loading="transferring[item.id]"
              @click="transferOne(item)"
            >一键转存</el-button>
          </div>

          <div v-if="expanded[item.id]" class="preview-panel">
            <div v-if="previewLoading[item.id]" class="ph-muted">加载文件列表…</div>
            <template v-else-if="previewFiles[item.id]">
              <div v-if="previewFiles[item.id].error" class="ph-muted">{{ previewFiles[item.id].error }}</div>
              <template v-else>
                <div class="preview-head ph-muted">
                  {{ previewFiles[item.id].title || '分享文件' }} · {{ previewFiles[item.id].fileCount || previewFiles[item.id].files?.length || 0 }} 个文件
                </div>
                <div class="file-list">
                  <div v-for="(file, idx) in previewFiles[item.id].files || []" :key="idx" class="file-row">
                    <span class="ph-muted">{{ file.isDir ? '📁' : '📄' }}</span>
                    <span class="file-name" :title="file.path || file.name">{{ file.name }}</span>
                    <span v-if="file.size" class="ph-muted">{{ formatBytes(file.size) }}</span>
                  </div>
                  <div v-if="!(previewFiles[item.id].files || []).length" class="ph-muted">该分享没有可预览的文件。</div>
                </div>
              </template>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div v-else class="ph-card pad">
      <EmptyState :icon="Search" title="输入关键词搜索资源" description="支持跨多个搜索源，结果按网盘类型筛选。" />
    </div>

    <!-- 分享链接直接转存弹窗 -->
    <el-dialog v-model="directDialog" title="分享链接直接转存" width="min(560px, 94vw)" append-to-body>
      <div class="direct-hint ph-muted">
        粘贴网盘分享链接，自动识别网盘类型并转存到已配置的目标目录。
      </div>
      <div class="direct-field">
        <div class="direct-label">分享链接</div>
        <el-input
          v-model="shareLink"
          placeholder="例如 https://pan.quark.cn/s/xxxxxxxx"
          clearable
          @keyup.enter="doDirectTransfer"
        >
          <template #prefix><el-icon><Link /></el-icon></template>
        </el-input>
      </div>
      <div class="direct-field">
        <div class="direct-label">提取码（可选）</div>
        <el-input v-model="shareCode" placeholder="如有提取码请填写" clearable />
      </div>
      <div v-if="detectedCloud" class="direct-detected ph-muted">
        识别为：<b>{{ detectedCloudLabel }}</b>
        <template v-if="!detectedCloudConfigured">
          <span class="direct-warn"> · 未添加{{ detectedCloudLabel }}</span>
          <el-button link type="primary" size="small" @click="goAddCloud">去添加网盘</el-button>
        </template>
        <span v-else class="direct-ok"> · 已配置账号，可直接转存</span>
      </div>
      <template #footer>
        <el-button @click="directDialog = false">取消</el-button>
        <el-button type="primary" :loading="directTransferring" @click="doDirectTransfer">直接转存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Film, Link, Search, Warning } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { formatBytes, formatDateTime } from '../utils/format.js';

const router = useRouter();

const keyword = ref('');
const searching = ref(false);
const hasSearched = ref(false);
const resources = ref([]);
const channelErrors = ref([]);
const activeCloud = ref('all');

// 分享链接直接转存
const directDialog = ref(false);
const shareLink = ref('');
const shareCode = ref('');
const directTransferring = ref(false);
const cloudAccounts = ref([]);
const cloudProviders = ref([]);

/** 按链接域名识别网盘类型 */
function detectCloudType(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return null;
  if (/pan\.quark\.cn|quark/.test(u)) return 'quark';
  if (/drive\.uc\.cn|uc\.cn/.test(u)) return 'uc';
  if (/115\.com|115cdn/.test(u)) return '115';
  if (/123pan\.com|123684\.com/.test(u)) return '123';
  if (/aliyundrive\.com|alipan\.com/.test(u)) return 'aliyun';
  if (/caiyun\.139\.com/.test(u)) return 'tianyi';
  return null;
}
const detectedCloud = computed(() => detectCloudType(shareLink.value));
const detectedProvider = computed(() =>
  cloudProviders.value.find((p) => p.value === detectedCloud.value) || null,
);
const detectedCloudLabel = computed(() =>
  detectedProvider.value?.label || detectedCloud.value || '未知网盘',
);
const detectedCloudConfigured = computed(() =>
  Boolean(detectedCloud.value) && cloudAccounts.value.some((a) => a.provider === detectedCloud.value),
);

async function loadCloudData() {
  try {
    const [accounts, providers] = await Promise.all([api.cloud.accounts(), api.cloud.providers()]);
    cloudAccounts.value = Array.isArray(accounts) ? accounts : (accounts?.items || []);
    cloudProviders.value = providers || [];
  } catch {
    cloudAccounts.value = [];
    cloudProviders.value = [];
  }
}

function goAddCloud() {
  directDialog.value = false;
  router.push({ path: '/cloud', query: { add: detectedCloud.value || '' } });
}

function openDirectDialog() {
  shareLink.value = '';
  shareCode.value = '';
  directDialog.value = true;
}

async function doDirectTransfer() {
  const url = shareLink.value.trim();
  if (!url) {
    ElMessage.warning('请粘贴网盘分享链接');
    return;
  }
  const cloudType = detectCloudType(url);
  if (!cloudType) {
    ElMessage.warning('无法识别该链接的网盘类型，请确认链接是否正确');
    return;
  }
  if (!cloudAccounts.value.some((a) => a.provider === cloudType)) {
    ElMessage.warning(`请先添加${detectedCloudLabel.value}账号后再转存`);
    return;
  }
  directTransferring.value = true;
  try {
    const result = await api.transfers.create({
      items: [{ shareUrl: url, cloudType, accessCode: shareCode.value.trim() }],
    });
    if (result.transfers?.length) {
      ElMessage.success('已创建转存任务，可在任务中心查看进度');
      shareLink.value = '';
      shareCode.value = '';
      directDialog.value = false;
    } else {
      ElMessage.error(result.rejected?.[0]?.reason || '转存失败');
    }
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    directTransferring.value = false;
  }
}

onMounted(loadCloudData);

const validity = reactive({});   // id -> { supported, valid, message }
const previewFiles = reactive({});
const previewLoading = reactive({});
const expanded = reactive({});
const transferring = reactive({});
const checking = ref(false);
const checkProgress = ref(0);
const checkTotal = ref(0);

const CLOUD_TABS = [
  { value: 'all', label: '全部' },
  { value: 'quark', label: '夸克' },
  { value: 'uc', label: 'UC' },
  { value: '115', label: '115' },
  { value: '123', label: '123' },
  { value: 'aliyun', label: '阿里云盘' },
  { value: 'other', label: '其它' },
];

const filteredResources = computed(() => {
  const list = resources.value;
  if (activeCloud.value === 'all') return list;
  if (activeCloud.value === 'other') {
    const known = new Set(['quark', 'uc', '115', '123', 'aliyun', 'panquark']);
    return list.filter((item) => !known.has(String(item.cloudType || '').toLowerCase()));
  }
  return list.filter((item) => {
    const type = String(item.cloudType || '').toLowerCase();
    return type === activeCloud.value || (activeCloud.value === 'quark' && type === 'panquark');
  });
});

const cloudTabs = computed(() => CLOUD_TABS.map((tab) => ({
  ...tab,
  count: tab.value === 'all' ? resources.value.length : filteredByCloud(tab.value).length,
})));

function filteredByCloud(value) {
  if (value === 'other') {
    const known = new Set(['quark', 'uc', '115', '123', 'aliyun', 'panquark']);
    return resources.value.filter((item) => !known.has(String(item.cloudType || '').toLowerCase()));
  }
  return resources.value.filter((item) => {
    const type = String(item.cloudType || '').toLowerCase();
    return type === value || (value === 'quark' && type === 'panquark');
  });
}

function sourceLabel(item) {
  const channel = String(item.searchChannel || item.source || '').toLowerCase();
  if (channel === 'pianku') return '片库';
  if (channel === 'seedhub') return 'SeedHub';
  return 'PanSou';
}
function sourceClass(item) {
  const channel = String(item.searchChannel || item.source || '').toLowerCase();
  if (channel === 'pianku') return 'pianku';
  if (channel === 'seedhub') return 'seedhub';
  return 'pansou';
}

function isInvalid(item) {
  return validity[item.id]?.valid === false;
}
function validClass(item) {
  const v = validity[item.id];
  if (!v) return 'checking';
  if (v.supported === false) return 'unknown';
  return v.valid === true ? 'valid' : v.valid === false ? 'invalid' : 'unknown';
}
function validLabel(item) {
  const v = validity[item.id];
  if (!v) return '检测中…';
  if (v.supported === false) return '未检测';
  return v.valid === true ? '有效' : v.valid === false ? `无效：${v.message || ''}` : '检测未知';
}

async function doSearch() {
  const q = keyword.value.trim();
  if (!q) {
    ElMessage.warning('请输入搜索关键词');
    return;
  }
  searching.value = true;
  hasSearched.value = true;
  channelErrors.value = [];
  resources.value = [];
  Object.keys(validity).forEach((k) => delete validity[k]);
  Object.keys(previewFiles).forEach((k) => delete previewFiles[k]);
  Object.keys(expanded).forEach((k) => delete expanded[k]);
  try {
    const result = await api.resources.search({ keyword: q });
    resources.value = result.items || [];
    channelErrors.value = result.channelErrors || [];
    // 结果先展示，有效性检测放后台跑，不阻塞页面（否则骨架屏要等全部检测完才消失）
    if (!resources.value.length) ElMessage.info('没有找到资源');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    searching.value = false;
  }
  // 后台逐条检测，边检测边更新状态；不 await
  checkAll(resources.value);
}

/** 并发（限 5）逐条检测资源有效性 */
async function checkAll(items) {
  const targets = items.filter((item) => item.id);
  if (!targets.length) return;
  checking.value = true;
  checkTotal.value = targets.length;
  checkProgress.value = 0;
  let index = 0;
  const worker = async () => {
    while (index < targets.length) {
      const item = targets[index++];
      try {
        validity[item.id] = await api.resources.check(item.id);
      } catch (error) {
        validity[item.id] = { supported: true, valid: null, message: error.message };
      } finally {
        checkProgress.value += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, targets.length) }, worker));
  checking.value = false;
}

async function togglePreview(item) {
  if (expanded[item.id]) {
    expanded[item.id] = false;
    return;
  }
  expanded[item.id] = true;
  if (previewFiles[item.id]) return;
  if (!item.id) {
    previewFiles[item.id] = { error: '该结果未入库，无法预览文件' };
    return;
  }
  previewLoading[item.id] = true;
  try {
    previewFiles[item.id] = await api.resources.files(item.id);
  } catch (error) {
    previewFiles[item.id] = { error: error.message };
  } finally {
    previewLoading[item.id] = false;
  }
}

async function transferOne(item) {
  if (!item.id) {
    ElMessage.warning('该结果未保存，无法转存');
    return;
  }
  transferring[item.id] = true;
  try {
    const result = await api.transfers.create({
      items: [{ resourceId: item.id }],
    });
    if (result.transfers?.length) {
      ElMessage.success('已创建转存任务，可在任务中心查看进度');
    } else {
      ElMessage.info(result.rejected?.[0]?.reason || '没有可转存的资源');
    }
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    transferring[item.id] = false;
  }
}
</script>

<style scoped>
.search-card { margin-bottom: 14px; }
.search-row { display: flex; align-items: center; gap: 10px; }
.search-row :deep(.el-input:first-child) { flex: 1; }
.hint-row { font-size: 14px; margin-top: 8px; }

.direct-hint { font-size: 14.5px; margin-bottom: 16px; }
.direct-field { margin-bottom: 14px; }
.direct-label { font-size: 15px; font-weight: 600; margin-bottom: 6px; }
.direct-detected { font-size: 14.5px; margin-top: 2px; }
.direct-warn { color: var(--ph-warn); }
.direct-ok { color: var(--ph-success, #16a34a); }

.cloud-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
.cloud-tab {
  border: 1px solid var(--ph-border); background: transparent; color: var(--ph-text-2);
  font-size: 14.5px; padding: 6px 14px; border-radius: 16px; cursor: pointer;
}
.cloud-tab:hover { border-color: var(--ph-accent); }
.cloud-tab.is-active { background: var(--ph-accent); color: #fff; border-color: var(--ph-accent); }
.tab-count { margin-left: 4px; opacity: 0.8; font-size: 13px; }

.result-meta { font-size: 14.5px; margin: 10px 2px; }
.error-block { display: flex; gap: 8px; align-items: flex-start; color: var(--ph-warn); font-size: 14.5px; margin-bottom: 10px; }
.resource-list { display: flex; flex-direction: column; gap: 10px; }
.resource-card { padding: 12px 14px; }
.resource-main { min-width: 0; }
.resource-title { font-size: 15.5px; font-weight: 600; line-height: 1.4; word-break: break-word; }
.resource-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
.res-tag { font-size: 13px; padding: 1px 7px; border-radius: 4px; background: var(--ph-panel-3); color: var(--ph-text-2); }
.res-tag.source.pansou { background: #2d6cdf; color: #fff; }
.res-tag.source.pianku { background: #8b5cf6; color: #fff; }
.res-tag.source.seedhub { background: #0d9488; color: #fff; }
.res-tag.valid { background: #16a34a; color: #fff; }
.res-tag.invalid { background: #dc2626; color: #fff; }
.res-tag.checking, .res-tag.unknown { background: var(--ph-panel-3); color: var(--ph-text-3); }
.resource-date { font-size: 13.5px; margin-top: 6px; }
.resource-actions { display: flex; gap: 8px; margin-top: 10px; }

.preview-panel { margin-top: 10px; padding: 10px 12px; background: var(--ph-panel-2); border-radius: 7px; font-size: 14px; }
.preview-head { margin-bottom: 6px; }
.file-list { max-height: 240px; overflow-y: auto; }
.file-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
.file-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
