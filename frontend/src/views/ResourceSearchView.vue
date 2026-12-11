<template>
  <div>
    <PageHeader title="资源搜索" description="调用你自己配置的 PanSou 搜索资源，按网盘、分辨率、季集筛选后一键转存到夸克。">
      <template #actions>
        <router-link to="/cloud">
          <el-button size="small">网盘与转存</el-button>
        </router-link>
        <router-link to="/settings">
          <el-button size="small" :icon="Setting">设置</el-button>
        </router-link>
      </template>
    </PageHeader>

    <div v-if="!configured" class="ph-card pad notice-block">
      <el-icon :size="18"><InfoFilled /></el-icon>
      <div>
        <strong>还没有配置 PanSou</strong>
        <p class="ph-muted">资源搜索依赖 PanSou 服务。请到「系统设置 → 资源搜索」填写地址，例如 <code>http://192.168.1.10:8085</code>。</p>
        <router-link to="/settings"><el-button size="small" type="primary">去配置</el-button></router-link>
      </div>
    </div>

    <div class="ph-card pad" v-else>
      <div class="search-row">
        <el-input
          v-model="keyword"
          placeholder="输入影视名称，例如：三体 / 爱情公寓 / 飞驰人生"
          size="large"
          clearable
          @keyup.enter="runSearch"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" size="large" :loading="searching" @click="runSearch">搜索</el-button>
      </div>

      <div class="filter-row">
        <el-select v-model="filters.cloudType" placeholder="网盘类型" clearable style="width: 120px">
          <el-option label="夸克" value="quark" />
          <el-option label="阿里云盘" value="aliyun" />
          <el-option label="115" value="115" />
          <el-option label="百度网盘" value="baidu" />
          <el-option label="UC" value="uc" />
          <el-option label="其他" value="others" />
        </el-select>
        <el-select v-model="filters.resolution" placeholder="分辨率" clearable style="width: 110px">
          <el-option label="2160p / 4K" value="2160p" />
          <el-option label="1080p" value="1080p" />
          <el-option label="720p" value="720p" />
        </el-select>
        <el-input v-model.number="filters.season" placeholder="季" style="width: 80px" clearable />
        <el-input v-model.number="filters.episode" placeholder="集" style="width: 80px" clearable />
        <el-select v-model="filters.sizeRange" placeholder="大小" clearable style="width: 130px">
          <el-option label="≥ 1 GB" value="1g" />
          <el-option label="≥ 5 GB" value="5g" />
          <el-option label="≥ 20 GB" value="20g" />
          <el-option label="≤ 2 GB" value="lt2g" />
        </el-select>
        <el-checkbox v-model="filters.onlyCovered" :disabled="!filters.episode">只看命中该集</el-checkbox>
        <span class="ph-spacer" />
        <el-button size="small" :icon="Refresh" @click="resetFilters">重置</el-button>
      </div>

      <div v-if="lastMeta" class="meta-line">
        <span>
          PanSou 返回 <b>{{ lastMeta.total }}</b> 条，去重后 <b>{{ lastMeta.deduped }}</b> 条，
          入库 <b>{{ lastMeta.saved }}</b> 条，用时 {{ lastMeta.latencyMs }} ms
          <template v-if="lastMeta.skippedByLimit">（超出上限未入库 {{ lastMeta.skippedByLimit }} 条）</template>
        </span>
        <span v-if="filtered.length !== results.length">筛选后显示 {{ filtered.length }} 条</span>
      </div>
    </div>

    <div v-if="searching" class="ph-card pad">
      <el-skeleton :rows="6" animated />
    </div>

    <EmptyState
      v-else-if="!searching && hasSearched && !filtered.length"
      :icon="Search"
      title="没有匹配的资源"
      :description="results.length ? '当前筛选条件过滤掉了全部结果，试着放宽条件。' : '换个关键词试试，或确认 PanSou 是否正常返回数据。'"
    />

    <div v-else-if="filtered.length" class="ph-card result-card">
      <div class="result-head">
        <el-checkbox
          :model-value="allSelected"
          :indeterminate="someSelected"
          @change="toggleAll"
        >全选本页</el-checkbox>
        <span class="ph-muted" style="font-size: 12px">
          匹配度是「与该剧的标题/年份/集数接近程度」，仅用于排序，不代表已补齐
        </span>
      </div>

      <div class="result-list">
        <div
          v-for="item in filtered"
          :key="item.shareUrl"
          class="result-item"
          :class="{ selected: selected.has(item.shareUrl) }"
        >
          <el-checkbox
            :model-value="selected.has(item.shareUrl)"
            @change="(value) => toggleOne(item.shareUrl, value)"
          />
          <div class="result-main">
            <div class="result-title" :title="item.title">{{ item.title }}</div>
            <div class="result-tags">
              <span class="ph-chip">{{ item.cloudTypeLabel || item.cloudType }}</span>
              <span v-if="item.resolution" class="ph-chip accent">{{ item.resolution }}</span>
              <span v-if="item.codec" class="ph-chip">{{ item.codec }}</span>
              <span v-if="item.isSeasonPack" class="ph-chip">合集</span>
              <span v-if="item.isComplete" class="ph-chip success">完结</span>
              <span v-if="item.subtitles" class="ph-chip">{{ item.subtitles }}</span>
              <span v-if="item.seasonNumber !== null" class="ph-chip">
                第 {{ item.seasonNumber }} 季
              </span>
              <span v-if="item.episodeStart !== null" class="ph-chip">
                {{ episodeRangeText(item) }}
              </span>
              <span v-if="item.coverage" class="ph-chip" :class="item.coverage.covered ? 'success' : 'warn'">
                覆盖缺失 {{ item.coverage.covered }}/{{ item.coverage.total }}
              </span>
              <span v-if="item.accessCode" class="ph-chip">
                提取码 {{ item.accessCode }}
              </span>
              <span v-if="item.valid === false" class="ph-chip danger">链接可能失效</span>
            </div>
          </div>
          <div class="result-stats">
            <div class="score">
              <span class="score-value">{{ Math.round(item.matchScore * 100) }}</span>
              <span class="score-label">匹配度</span>
            </div>
            <div class="size">{{ item.sizeBytes ? formatBytes(item.sizeBytes) : '大小未知' }}</div>
            <div class="time">{{ item.publishedAt ? fromNow(item.publishedAt) : '时间未知' }}</div>
          </div>
          <div class="result-actions">
            <el-button size="small" :icon="Download" @click="transferOne(item)">转存</el-button>
            <el-button
              size="small"
              :icon="Star"
              :type="item.favorited ? 'warning' : 'default'"
              :plain="true"
              @click="toggleFavorite(item)"
            >{{ item.favorited ? '已收藏' : '收藏' }}</el-button>
            <el-button
              size="small"
              link
              :loading="checking === item.id"
              :disabled="!item.id"
              @click="checkLink(item)"
            >校验</el-button>
          </div>
        </div>
      </div>

      <div v-if="selected.size" class="batch-bar">
        <span>已选 <b>{{ selected.size }}</b> 个资源</span>
        <span class="ph-muted" style="font-size: 12px">目标目录：{{ targetPath }}</span>
        <span class="ph-spacer" />
        <el-button size="small" @click="selected.clear()">清空</el-button>
        <el-button size="small" type="primary" :icon="Download" :loading="submitting" @click="transferSelected">
          批量转存到夸克
        </el-button>
      </div>
    </div>

    <div v-if="!hasSearched && configured" class="ph-card pad hint-block">
      <el-icon :size="18"><InfoFilled /></el-icon>
      <div>
        <strong>搜索的是你自己的 PanSou</strong>
        <p class="ph-muted">
          PanHub 不内置任何资源站。结果里的分辨率、集数、大小都是从资源名称解析出来的，
          解析不到就显示「未知」，不会编造。转存只支持夸克网盘（需在设置里填 Cookie）。
        </p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Download, InfoFilled, Refresh, Search, Setting, Star } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { formatBytes, fromNow } from '../utils/format.js';

const keyword = ref('');
const searching = ref(false);
const submitting = ref(false);
const hasSearched = ref(false);
const results = ref([]);
const lastMeta = ref(null);
const configured = ref(false);
const targetPath = ref('/PanHub');
const selected = reactive(new Set());
const checking = ref(null);

const filters = reactive({
  cloudType: '',
  resolution: '',
  season: '',
  episode: '',
  sizeRange: '',
  onlyCovered: false,
});

const sizeBounds = computed(() => {
  switch (filters.sizeRange) {
    case '1g':
      return { minSize: 1 * 1024 ** 3 };
    case '5g':
      return { minSize: 5 * 1024 ** 3 };
    case '20g':
      return { minSize: 20 * 1024 ** 3 };
    case 'lt2g':
      return { maxSize: 2 * 1024 ** 3 };
    default:
      return {};
  }
});

const filtered = computed(() => {
  let output = results.value;
  if (filters.cloudType) output = output.filter((item) => item.cloudType === filters.cloudType);
  if (filters.resolution) output = output.filter((item) => item.resolution === filters.resolution);
  if (filters.season !== '' && filters.season !== null && filters.season !== undefined) {
    output = output.filter((item) => item.seasonNumber === null || Number(item.seasonNumber) === Number(filters.season));
  }
  if (filters.episode !== '' && filters.episode !== null && filters.episode !== undefined) {
    const target = Number(filters.episode);
    output = output.filter(
      (item) => item.episodeStart !== null && item.episodeStart <= target && (item.episodeEnd ?? item.episodeStart) >= target,
    );
  }
  if (sizeBounds.value.minSize) output = output.filter((item) => (item.sizeBytes || 0) >= sizeBounds.value.minSize);
  if (sizeBounds.value.maxSize) output = output.filter((item) => item.sizeBytes && item.sizeBytes <= sizeBounds.value.maxSize);
  if (filters.onlyCovered) output = output.filter((item) => item.coversTarget === 'covered');
  return output;
});

const allSelected = computed(
  () => filtered.value.length > 0 && filtered.value.every((item) => selected.has(item.shareUrl)),
);
const someSelected = computed(
  () => filtered.value.some((item) => selected.has(item.shareUrl)) && !allSelected.value,
);

function episodeRangeText(item) {
  const start = String(item.episodeStart).padStart(2, '0');
  if (item.episodeEnd && item.episodeEnd !== item.episodeStart) {
    return `E${start} - E${String(item.episodeEnd).padStart(2, '0')}`;
  }
  return `E${start}`;
}

async function loadConfig() {
  try {
    const settings = await api.settings.list();
    const map = new Map((settings || []).map((item) => [item.key, item]));
    configured.value = Boolean(map.get('pansou.baseUrl')?.value);
    targetPath.value = map.get('quark.targetPath')?.value || '/PanHub';
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function runSearch() {
  if (!keyword.value.trim()) {
    ElMessage.warning('请输入搜索关键词');
    return;
  }
  searching.value = true;
  selected.clear();
  try {
    const result = await api.resources.search({
      keyword: keyword.value.trim(),
      filters: {},
      save: true,
    });
    results.value = result.items || [];
    lastMeta.value = {
      total: result.total,
      deduped: result.deduped,
      saved: result.saved,
      latencyMs: result.latencyMs,
      skippedByLimit: result.skippedByLimit,
    };
    hasSearched.value = true;
    if (!results.value.length) ElMessage.info('PanSou 没有返回结果');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    searching.value = false;
  }
}

function resetFilters() {
  filters.cloudType = '';
  filters.resolution = '';
  filters.season = '';
  filters.episode = '';
  filters.sizeRange = '';
  filters.onlyCovered = false;
}

function toggleOne(url, checked) {
  if (checked) selected.add(url);
  else selected.delete(url);
}

function toggleAll(checked) {
  if (checked) filtered.value.forEach((item) => selected.add(item.shareUrl));
  else selected.clear();
}

function collectItems() {
  return results.value
    .filter((item) => selected.has(item.shareUrl))
    .filter((item) => item.cloudType === 'quark')
    .map((item) => ({
      resourceId: item.id || null,
      shareUrl: item.shareUrl,
      accessCode: item.accessCode || '',
      cloudType: item.cloudType,
      title: item.title,
    }));
}

async function transferOne(item) {
  if (item.cloudType !== 'quark') {
    ElMessage.warning('目前只支持转存夸克网盘资源');
    return;
  }
  await submitTransfer([
    {
      resourceId: item.id || null,
      shareUrl: item.shareUrl,
      accessCode: item.accessCode || '',
      cloudType: item.cloudType,
      title: item.title,
    },
  ]);
}

async function transferSelected() {
  const items = collectItems();
  if (!items.length) {
    ElMessage.warning('请选择夸克网盘的资源');
    return;
  }
  await submitTransfer(items);
}

async function submitTransfer(items) {
  try {
    await ElMessageBox.confirm(
      `将 ${items.length} 个资源转存到夸克目录「${targetPath.value}」，会真实占用网盘空间。`,
      '确认转存',
      { confirmButtonText: '开始转存', cancelButtonText: '取消', type: 'warning' },
    );
  } catch {
    return;
  }

  submitting.value = true;
  try {
    const result = await api.transfers.create({ items, targetPath: targetPath.value });
    const parts = [];
    if (result.transfers?.length) parts.push(`已排队 ${result.transfers.length} 个`);
    if (result.duplicates?.length) parts.push(`${result.duplicates.length} 个已转存过，跳过`);
    if (result.rejected?.length) parts.push(`${result.rejected.length} 个被拒绝`);
    ElMessage.success(parts.join('，') || '没有可转存的资源');
    if (result.rejected?.length) {
      ElMessage.warning(`被拒绝：${result.rejected.map((item) => item.reason).join('；')}`);
    }
    selected.clear();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    submitting.value = false;
  }
}

async function toggleFavorite(item) {
  if (!item.id) return;
  try {
    await api.resources.favorite(item.id, !item.favorited);
    item.favorited = !item.favorited;
    ElMessage.success(item.favorited ? '已收藏' : '已取消收藏');
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function checkLink(item) {
  if (!item.id) return;
  checking.value = item.id;
  try {
    const result = await api.resources.check(item.id);
    if (result.supported === false) {
      ElMessage.info(result.message);
    } else if (result.valid) {
      ElMessage.success(`${result.message}${result.shareTitle ? `：${result.shareTitle}` : ''}`);
      item.valid = true;
    } else {
      ElMessage.warning(result.message);
      item.valid = false;
    }
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    checking.value = null;
  }
}

onMounted(loadConfig);
</script>

<style scoped>
.notice-block,
.hint-block {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  font-size: 13px;
}
.notice-block p,
.hint-block p {
  margin: 6px 0 10px;
  font-size: 12.5px;
  line-height: 1.7;
}
.notice-block code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-2);
  padding: 1px 5px;
  border-radius: 4px;
}
.search-row {
  display: flex;
  gap: 10px;
}
.search-row .el-input {
  flex: 1;
}
.filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  flex-wrap: wrap;
}
.meta-line {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--ph-border);
  font-size: 12px;
  color: var(--ph-text-3);
  flex-wrap: wrap;
}
.meta-line b {
  color: var(--ph-text);
}
.result-card {
  margin-top: 14px;
  padding: 0;
  overflow: hidden;
}
.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--ph-border);
  background: var(--ph-panel-2);
}
.result-list {
  max-height: none;
}
.result-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--ph-border);
  transition: background 0.15s ease;
}
.result-item:last-child {
  border-bottom: none;
}
.result-item:hover {
  background: var(--ph-panel-2);
}
.result-item.selected {
  background: var(--ph-accent-soft);
}
.result-main {
  flex: 1;
  min-width: 0;
}
.result-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.result-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
}
.result-stats {
  flex: none;
  width: 132px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  align-items: flex-end;
  font-size: 11.5px;
  color: var(--ph-text-3);
}
.score {
  display: flex;
  align-items: baseline;
  gap: 4px;
}
.score-value {
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--ph-accent);
}
.score-label {
  font-size: 10.5px;
}
.result-actions {
  flex: none;
  display: flex;
  gap: 6px;
  align-items: center;
}
.batch-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--ph-border);
  background: var(--ph-panel-2);
  font-size: 12.5px;
  position: sticky;
  bottom: 0;
}
.batch-bar b {
  color: var(--ph-accent);
}
.ph-chip.danger {
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
}
@media (max-width: 900px) {
  .result-stats {
    display: none;
  }
  .result-actions {
    flex-direction: column;
    align-items: flex-end;
  }
  .result-actions .el-button + .el-button {
    margin-left: 0;
  }
}
@media (max-width: 640px) {
  .search-row {
    flex-direction: column;
  }
  .result-item {
    align-items: flex-start;
  }
  .result-actions {
    flex-direction: column;
  }
}
</style>
