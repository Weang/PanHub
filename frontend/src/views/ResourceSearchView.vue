<template>
  <div>
    <PageHeader title="搜索资源" description="通过 PanSou 搜索网盘资源，按网盘筛选、预览文件、检测有效性后一键转存。">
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
          ref="keywordInput"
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
        搜索源为 PanSou；转存目录按网盘配置自动处理。
      </div>
    </div>

    <!-- 网盘 tab：只列 PanHub 支持的网盘类型（随后端 providers 动态同步） -->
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
      <el-checkbox v-model="onlyAvailable" class="only-available-check">只显示可用资源</el-checkbox>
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
              <span class="res-tag cloud">{{ item.cloudTypeLabel || item.cloudType || '其他' }}</span>
              <span v-if="item.resolution" class="res-tag">{{ item.resolution }}</span>
              <span v-if="item.sizeBytes" class="res-tag">{{ formatBytes(item.sizeBytes) }}</span>
              <span v-if="item.seasonRange" class="res-tag">{{ item.seasonRange }}</span>
              <span v-if="item.episodeRange" class="res-tag">{{ item.episodeRange }}</span>
              <span v-if="item.isSeasonPack" class="res-tag">整季</span>
              <span v-if="item.accessCode" class="res-tag">码 {{ item.accessCode }}</span>
              <span v-if="showValidity(item)" class="res-tag" :class="validClass(item)">{{ validLabel(item) }}</span>
            </div>
            <div v-if="item.publishedAt" class="resource-date ph-muted">发布于 {{ formatDateTime(item.publishedAt) }}</div>
          </div>
          <div class="resource-actions">
            <el-button size="small" @click="openShareLink(item)">
              <el-icon><Link /></el-icon><span>跳转网盘</span>
            </el-button>
            <template v-if="!isInvalid(item)">
              <el-button size="small" :loading="previewLoading[item.id]" @click="togglePreview(item)">
                {{ expanded[item.id] ? '收起预览' : '预览' }}
              </el-button>
              <el-button
                type="primary"
                size="small"
                :loading="transferring[item.id]"
                @click="openTransferDialog(item)"
              >转存到网盘</el-button>
            </template>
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

    <!-- 转存到网盘：先确认 TMDB 影视，再选择目标账号 -->
    <el-dialog v-model="transferDialog" title="确认影视并转存" width="min(620px, 95vw)" append-to-body>
      <div class="transfer-media-section">
        <div class="section-label">目标影视</div>
        <div class="transfer-hint ph-muted">
          已用搜索标题“{{ transferSearchKeyword }}”查询 TMDB，确认后按该影视执行转存与入库整理。
        </div>

        <div v-if="mediaInitialLoading" class="media-loading ph-muted">
          <el-icon class="is-loading"><Loading /></el-icon>
          <span>正在查询 TMDB 影视信息…</span>
        </div>

        <template v-else-if="transferMedia">
          <div class="media-selected">
            <img v-if="transferMedia.posterUrl" :src="transferMedia.posterUrl" :alt="transferMedia.title" class="media-poster" />
            <div v-else class="media-poster media-poster-empty">无海报</div>
            <div class="media-info">
              <div class="media-title">{{ transferMedia.title }}</div>
              <div class="media-sub ph-muted">
                {{ transferMedia.year || '年份未知' }} · {{ transferMedia.type === 'series' ? '电视剧' : '电影' }}
                <span v-if="transferMedia.local"> · 本地已有</span>
              </div>
              <div v-if="transferMedia.originalTitle && transferMedia.originalTitle !== transferMedia.title" class="media-sub ph-muted">
                原名：{{ transferMedia.originalTitle }}
              </div>
            </div>
            <el-button link type="primary" @click="toggleMediaSearch">
              {{ mediaSearchOpen ? '收起搜索' : '更换影视' }}
            </el-button>
          </div>
        </template>

        <el-alert
          v-else
          type="warning"
          :closable="false"
          show-icon
          title="未找到匹配的影视，请手动搜索并选择"
          class="media-alert"
        />
        <div v-if="mediaError && transferMedia" class="media-error">{{ mediaError }}</div>

        <div v-if="mediaSearchOpen" class="media-search-panel">
          <div class="media-search-row">
            <el-input
              v-model="mediaQuery"
              placeholder="输入影视名称搜索 TMDB"
              clearable
              @keyup.enter="doManualMediaSearch"
            />
            <el-button type="primary" plain :loading="mediaSearching" @click="doManualMediaSearch">搜索</el-button>
          </div>
          <div class="media-search-tools">
            <span class="ph-muted">类型</span>
            <el-radio-group v-model="mediaSearchType" size="small" @change="doManualMediaSearch">
              <el-radio-button value="">全部</el-radio-button>
              <el-radio-button value="movie">电影</el-radio-button>
              <el-radio-button value="series">电视剧</el-radio-button>
            </el-radio-group>
            <span v-if="mediaCandidates.length" class="ph-muted">共 {{ mediaCandidates.length }} 个结果，点击选择</span>
          </div>
          <div v-if="mediaError && !transferMedia" class="media-error">{{ mediaError }}</div>
          <div v-if="mediaSearching" class="ph-muted media-search-tip">正在搜索…</div>
          <div v-else-if="mediaSearchOpen && !mediaCandidates.length && !mediaError" class="ph-muted media-search-tip">
            输入片名后点击搜索
          </div>
          <div v-else-if="!mediaSearching && mediaCandidates.length" class="media-results">
            <button
              v-for="item in mediaCandidates"
              :key="`${item.type}:${item.tmdbId}`"
              type="button"
              class="media-result-item"
              :class="{ 'is-selected': transferMedia && transferMedia.tmdbId === item.tmdbId && transferMedia.type === item.type }"
              @click="selectTransferMedia(item)"
            >
              <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.title" class="media-result-poster" />
              <span class="media-result-copy">
                <span class="media-result-title">{{ item.title }}</span>
                <span class="media-result-sub ph-muted">
                  {{ item.year || '年份未知' }} · {{ item.type === 'series' ? '电视剧' : '电影' }}
                  <template v-if="item.originalTitle && item.originalTitle !== item.title"> · {{ item.originalTitle }}</template>
                  <template v-if="item.local"> · 本地已有</template>
                </span>
              </span>
              <el-icon v-if="transferMedia && transferMedia.tmdbId === item.tmdbId && transferMedia.type === item.type" class="media-result-check"><Check /></el-icon>
            </button>
          </div>
        </div>
      </div>

      <div class="transfer-account-section">
        <div class="section-label">转存账号</div>
        <div class="transfer-hint ph-muted">
          检测到该资源为 <b>{{ transferTargetLabel }}</b>，请选择要转存到的账号（仅列出同类型网盘）。
        </div>
        <div v-if="!transferTargetAccounts.length" class="transfer-empty">
          <span>暂无可用的{{ transferTargetLabel }}账号</span>
          <el-button link type="primary" size="small" @click="goAddTransferCloud">去添加网盘</el-button>
        </div>
        <el-radio-group v-else v-model="selectedTransferAccountId" class="transfer-account-list">
          <el-radio
            v-for="account in transferTargetAccounts"
            :key="account.id"
            :value="account.id"
            class="transfer-account-item"
          >
            <span class="ta-avatar">
              <img v-if="account.avatar" :src="account.avatar" :alt="account.nickname || account.name" />
              <template v-else>{{ (account.nickname || account.name || '?').slice(0, 1) }}</template>
            </span>
            <span class="ta-copy">
              <span class="ta-name-row">
                <span class="ta-name" :title="account.nickname || account.name">{{ account.nickname || account.name }}</span>
                <span v-if="account.isDefault" class="ta-default">默认</span>
              </span>
              <span class="ta-meta">{{ accountSubText(account) }}</span>
            </span>
          </el-radio>
        </el-radio-group>
      </div>
      <template #footer>
        <el-button @click="transferDialog = false">取消</el-button>
        <el-button
          type="primary"
          :loading="transferring[transferTarget?.id]"
          :disabled="!selectedTransferAccountId || !transferMedia || mediaInitialLoading"
          @click="confirmTransfer"
        >确认转存并入库</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Check, Film, Link, Loading, Search, Warning } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { formatBytes, formatDateTime } from '../utils/format.js';
import { openUrlInNewTab } from '../utils/discoverOpen.js';

const router = useRouter();
const route = useRoute();

const keyword = ref('');
const keywordInput = ref(null);
const searching = ref(false);
const hasSearched = ref(false);
const resources = ref([]);
const channelErrors = ref([]);
const activeCloud = ref('all');
const onlyAvailable = ref(false);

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

// 从任务日志快捷跳转过来：把失败时用的剧名/关键词填进搜索框并自动搜索，直接展示结果
watch(() => route.query.q, (value) => {
  const keywordFromRoute = String(Array.isArray(value) ? value[0] : value ?? '').trim();
  if (!keywordFromRoute) return;
  keyword.value = keywordFromRoute;
  // 关键词换了就别留着上一次的搜索结果，避免以为已经搜过新剧
  hasSearched.value = false;
  resources.value = [];
  channelErrors.value = [];
  nextTick(() => {
    keywordInput.value?.focus?.();
    doSearch();
  });
}, { immediate: true });

const validity = reactive({});   // id -> { supported, valid, message }
const previewFiles = reactive({});
const previewLoading = reactive({});
const expanded = reactive({});
const transferring = reactive({});
const checking = ref(false);
const checkProgress = ref(0);
const checkTotal = ref(0);

// 转存到网盘：先确认 TMDB 影视，再选择账号
const transferDialog = ref(false);
const transferTarget = ref(null);
const selectedTransferAccountId = ref(null);
const lastSearchKeyword = ref('');
const transferSearchKeyword = ref('');
const transferMedia = ref(null);
const mediaCandidates = ref([]);
const mediaQuery = ref('');
const mediaSearchType = ref('');
const mediaSearchOpen = ref(false);
const mediaSearching = ref(false);
const mediaInitialLoading = ref(false);
const mediaError = ref('');
let mediaRequestSeq = 0;

/** tab 的网盘类型：来自后端 providers（PanHub 支持的网盘类型），后端新增类型会自动同步到这里 */
const CLOUD_TAB_LABELS = {
  quark: '夸克',
  uc: 'UC',
  '115': '115',
  '123': '123',
  guangya: '光鸭',
  tianyi: '天翼',
};

function matchCloud(item, value) {
  const type = String(item.cloudType || '').toLowerCase();
  // panquark 是 PanSou 对夸克的另一种写法，统一归到 quark
  return type === value || (value === 'quark' && type === 'panquark');
}

/** 归一化网盘类型：panquark 统一归到 quark，与后端 provider value 对齐 */
function normalizeCloudType(type) {
  const value = String(type || '').toLowerCase();
  return value === 'panquark' ? 'quark' : value;
}

function cloudTypeLabel(type) {
  const value = normalizeCloudType(type);
  return CLOUD_TAB_LABELS[value]
    || cloudProviders.value.find((p) => String(p.value).toLowerCase() === value)?.label
    || value
    || '该网盘';
}

/** 转存弹窗：只列出与该资源同一种网盘的账号；顺序沿用接口返回（is_default DESC, id ASC，首个即默认账号） */
const transferTargetAccounts = computed(() => {
  const type = normalizeCloudType(transferTarget.value?.cloudType);
  if (!type) return [];
  return cloudAccounts.value.filter((a) => normalizeCloudType(a.provider) === type);
});
const transferTargetLabel = computed(() => cloudTypeLabel(transferTarget.value?.cloudType));

function accountRemaining(account) {
  const total = Number(account?.quotaTotal) || 0;
  if (total <= 0) return '';
  const used = Number(account?.quotaUsed) || 0;
  return `剩余 ${formatBytes(Math.max(0, total - used))}`;
}

function accountSubText(account) {
  const parts = [];
  const display = account?.nickname || account?.name || '';
  if (account?.name && display && account.name !== display) parts.push(account.name);
  const remaining = accountRemaining(account);
  if (remaining) parts.push(remaining);
  if (!parts.length) parts.push(`${transferTargetLabel.value}账号`);
  return parts.join(' · ');
}

async function loadTransferMedia(queryText, type = '', { initial = false } = {}) {
  const q = String(queryText || '').trim();
  if (!q) {
    if (initial) {
      mediaError.value = '搜索标题为空，请手动搜索并选择影视';
      mediaSearchOpen.value = true;
      mediaInitialLoading.value = false;
    } else {
      ElMessage.warning('请输入影视名称');
    }
    return;
  }
  const seq = ++mediaRequestSeq;
  mediaSearching.value = true;
  if (initial) mediaInitialLoading.value = true;
  mediaError.value = '';
  try {
    const params = { q };
    if (type) params.type = type;
    const result = await api.resources.tmdbSearch(params);
    if (seq !== mediaRequestSeq) return;
    const items = Array.isArray(result?.items) ? result.items : [];
    mediaCandidates.value = items;
    if (initial) {
      // 初始查询按 TMDB 返回顺序默认采用第一个；多个结果可点“更换影视”手动选
      transferMedia.value = items[0] || null;
      if (items.length) {
        mediaSearchOpen.value = false;
      } else {
        mediaSearchOpen.value = true;
        mediaError.value = '未找到匹配的影视，请手动搜索并选择';
      }
    } else if (!items.length) {
      mediaError.value = '没有找到匹配的影视，请调整关键词或类型';
    }
  } catch (error) {
    if (seq !== mediaRequestSeq) return;
    mediaCandidates.value = [];
    const message = error.message || '查询 TMDB 失败，请稍后重试或手动搜索';
    mediaError.value = message;
    if (initial) {
      transferMedia.value = null;
      mediaSearchOpen.value = true;
    }
  } finally {
    if (seq === mediaRequestSeq) {
      mediaSearching.value = false;
      mediaInitialLoading.value = false;
    }
  }
}

function openTransferDialog(item) {
  if (!item?.id) {
    ElMessage.warning('该结果未保存，无法转存');
    return;
  }
  transferTarget.value = item;
  // 系统默认选中：接口已按 is_default DESC, id ASC 排序，首个即后端默认规则会选中的账号
  selectedTransferAccountId.value = transferTargetAccounts.value[0]?.id || null;
  transferDialog.value = true;

  const query = lastSearchKeyword.value || keyword.value.trim();
  transferSearchKeyword.value = query;
  transferMedia.value = null;
  mediaCandidates.value = [];
  mediaQuery.value = query;
  mediaSearchType.value = '';
  mediaSearchOpen.value = false;
  mediaError.value = '';
  mediaInitialLoading.value = true;
  loadTransferMedia(query, '', { initial: true });
}

function toggleMediaSearch() {
  mediaSearchOpen.value = !mediaSearchOpen.value;
  if (mediaSearchOpen.value && !mediaCandidates.value.length && !mediaSearching.value) {
    doManualMediaSearch();
  }
}

function doManualMediaSearch() {
  loadTransferMedia(mediaQuery.value, mediaSearchType.value);
}

function selectTransferMedia(item) {
  transferMedia.value = item;
  mediaSearchOpen.value = false;
  mediaError.value = '';
}

function goAddTransferCloud() {
  transferDialog.value = false;
  router.push({ path: '/cloud', query: { add: normalizeCloudType(transferTarget.value?.cloudType) || '' } });
}

async function confirmTransfer() {
  const item = transferTarget.value;
  const media = transferMedia.value;
  if (!item?.id || !selectedTransferAccountId.value) return;
  if (!media) {
    ElMessage.warning('请先确认要入库的影视');
    return;
  }
  transferring[item.id] = true;
  try {
    // 走后端完整入库链路：跳过搜索选优，直接转存用户选定资源并按选定 TMDB 影视整理、通知扫描
    const result = await api.ingest.run({
      tmdbId: media.tmdbId,
      type: media.type,
      title: media.title,
      year: media.year,
      posterUrl: media.posterUrl || null,
      resourceId: item.id,
      cloudAccountId: selectedTransferAccountId.value,
      provider: normalizeCloudType(item.cloudType) || 'quark',
    });
    if (result?.task || result?.run) {
      ElMessage.success('已创建转存入库任务，可在任务中心查看进度');
      transferDialog.value = false;
    } else {
      ElMessage.error('创建转存入库任务失败');
    }
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    transferring[item.id] = false;
  }
}

/** 勾选「只显示可用资源」后，仅保留有效性检测通过的资源（检测中的先隐藏） */
function matchAvailable(item) {
  return !onlyAvailable.value || validity[item.id]?.valid === true;
}

const filteredResources = computed(() => {
  const list = resources.value.filter(matchAvailable);
  if (activeCloud.value === 'all') return list;
  return list.filter((item) => matchCloud(item, activeCloud.value));
});

const cloudTabs = computed(() => {
  const tabs = [{ value: 'all', label: '全部', count: resources.value.filter(matchAvailable).length }];
  for (const provider of cloudProviders.value) {
    const value = String(provider.value || '').toLowerCase();
    if (!value) continue;
    tabs.push({
      value,
      label: CLOUD_TAB_LABELS[value] || provider.label || value,
      count: resources.value.filter((item) => matchAvailable(item) && matchCloud(item, value)).length,
    });
  }
  return tabs;
});

function isInvalid(item) {
  return validity[item.id]?.valid === false;
}
/** 跳转打开网盘分享链接（新标签页） */
function openShareLink(item) {
  if (!item.shareUrl) {
    ElMessage.warning('该资源没有分享链接');
    return;
  }
  openUrlInNewTab(item.shareUrl);
}
/** 不支持有效性检测的网盘（如非夸克）不再显示「未检测」标签 */
function showValidity(item) {
  return validity[item.id]?.supported !== false;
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
  lastSearchKeyword.value = q;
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

.transfer-hint { font-size: 14.5px; margin-bottom: 12px; }
.transfer-media-section { margin-bottom: 18px; }
.transfer-account-section { padding-top: 14px; border-top: 1px solid var(--ph-border); }
.section-label { font-size: 15px; font-weight: 600; margin-bottom: 6px; }
.media-loading { display: flex; align-items: center; gap: 8px; padding: 14px; border: 1px solid var(--ph-border); border-radius: 8px; }
.media-selected { display: flex; align-items: center; gap: 12px; padding: 10px; border: 1px solid var(--ph-border); border-radius: 8px; background: var(--ph-panel-2); }
.media-poster { width: 54px; height: 80px; object-fit: cover; border-radius: 5px; flex: none; background: var(--ph-panel-3); }
.media-poster-empty { display: flex; align-items: center; justify-content: center; font-size: 11px; color: var(--ph-text-3); }
.media-info { flex: 1; min-width: 0; }
.media-title { font-size: 15.5px; font-weight: 600; line-height: 1.4; word-break: break-word; }
.media-sub { font-size: 13px; margin-top: 4px; word-break: break-word; }
.media-alert { margin-top: 2px; }
.media-error { font-size: 13.5px; color: var(--ph-warn); margin-top: 8px; }
.media-search-panel { margin-top: 10px; padding: 10px; border: 1px solid var(--ph-border); border-radius: 8px; }
.media-search-row { display: flex; gap: 8px; align-items: center; }
.media-search-row :deep(.el-input) { flex: 1; }
.media-search-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 9px; font-size: 13px; }
.media-search-tip { font-size: 13.5px; padding: 12px 2px 4px; }
.media-results { display: flex; flex-direction: column; gap: 6px; margin-top: 9px; max-height: 260px; overflow-y: auto; }
.media-result-item { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 8px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--ph-text-1); text-align: left; cursor: pointer; }
.media-result-item:hover { background: var(--ph-panel-2); }
.media-result-item.is-selected { border-color: var(--ph-accent); background: var(--ph-panel-2); }
.media-result-poster { width: 34px; height: 50px; object-fit: cover; border-radius: 4px; flex: none; background: var(--ph-panel-3); }
.media-result-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.media-result-title { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.media-result-sub { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.media-result-check { color: var(--ph-accent); flex: none; }
.transfer-empty { display: flex; align-items: center; gap: 6px; font-size: 14.5px; color: var(--ph-text-3); padding: 8px 0; }
.transfer-account-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 10px;
  width: 100%;
  align-items: stretch;
}
.transfer-account-item {
  display: flex;
  align-items: center;
  width: 100%;
  height: auto;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  background: var(--ph-panel);
  white-space: normal;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}
.transfer-account-item:hover { border-color: var(--ph-border-strong); background: var(--ph-panel-2); }
.transfer-account-item.is-checked {
  border-color: var(--ph-accent);
  background: var(--ph-panel-2);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ph-accent) 30%, transparent);
}
.transfer-account-item :deep(.el-radio__input) { flex: none; }
.transfer-account-item :deep(.el-radio__label) {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
  padding-left: 10px;
  font-size: 0;
}
.ta-avatar {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 50%;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--ph-panel-3);
  color: var(--ph-text-2);
  font-size: 14px;
  font-weight: 650;
}
.ta-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ta-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ta-name-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ta-name {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ta-default {
  flex: none;
  font-size: 11px;
  line-height: 17px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--ph-accent);
  color: #fff;
}
.ta-meta {
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--ph-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 14px 0; }
.cloud-tab {
  border: 1px solid var(--ph-border); background: transparent; color: var(--ph-text-2);
  font-size: 14.5px; padding: 6px 14px; border-radius: 16px; cursor: pointer;
}
.cloud-tab:hover { border-color: var(--ph-accent); }
.cloud-tab.is-active { background: var(--ph-accent); color: #fff; border-color: var(--ph-accent); }
.tab-count { margin-left: 4px; opacity: 0.8; font-size: 13px; }
.only-available-check { margin-left: auto; white-space: nowrap; font-size: 14.5px; }

.result-meta { font-size: 14.5px; margin: 10px 2px; }
.error-block { display: flex; gap: 8px; align-items: flex-start; color: var(--ph-warn); font-size: 14.5px; margin-bottom: 10px; }
.resource-list { display: flex; flex-direction: column; gap: 10px; }
.resource-card { padding: 12px 14px; }
.resource-main { min-width: 0; }
.resource-title { font-size: 15.5px; font-weight: 600; line-height: 1.4; word-break: break-word; }
.resource-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
.res-tag { font-size: 13px; padding: 1px 7px; border-radius: 4px; background: var(--ph-panel-3); color: var(--ph-text-2); }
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
