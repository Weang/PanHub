<template>
  <div>
    <PageHeader v-if="!embedded" title="电影合集" description="按 TMDB 合集归类，一眼看出哪些系列还没收全。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
        <el-button :loading="syncing" @click="syncFromLibrary">
          <el-icon><MagicStick /></el-icon>
          <span>从本地电影补齐</span>
        </el-button>
        <el-button type="primary" :loading="refreshing" @click="refreshAll">
          <el-icon><Download /></el-icon>
          <span>拉取合集成员</span>
        </el-button>
      </template>
    </PageHeader>

    <!-- 嵌入影视库 tab 时自带一行操作按钮 -->
    <div v-else class="embedded-actions">
      <span class="ph-muted" style="font-size: 12.5px">按 TMDB 合集归类，看看哪些系列还没收全。</span>
      <span class="ph-spacer" />
      <el-button size="small" :loading="loading" :icon="Refresh" @click="load">刷新</el-button>
      <el-button size="small" :loading="syncing" :icon="MagicStick" @click="syncFromLibrary">从本地电影补齐</el-button>
      <el-button size="small" type="primary" :loading="refreshing" :icon="Download" @click="refreshAll">拉取合集成员</el-button>
    </div>

    <!-- 存量合集未出现的原因说明 + 一键补齐 -->
    <div class="hint-bar">
      <el-icon><InfoFilled /></el-icon>
      <div class="hint-text">
        <b>合集没显示？</b> 合集归属来自 TMDB 元数据扫描，而扫描默认跳过近期已同步的电影——升级前就同步完的存量电影不会被回填。
        点「从本地电影补齐」会逐部检查它们的 TMDB 合集归属并拉取成员；之后再「拉取合集成员」保持最新。
      </div>
    </div>

    <div class="stat-row">
      <StatCard label="合集数" :value="stats.collections" :icon="Grid" />
      <StatCard label="合集内影片" :value="stats.members" :icon="Film" />
      <StatCard label="已入库" :value="stats.owned" :icon="CircleCheck" tone="success" />
      <StatCard label="缺失影片" :value="stats.missing" :icon="WarningFilled" :tone="stats.missing ? 'danger' : 'muted'" />
    </div>

    <div class="ph-card pad" style="margin-bottom: 16px">
      <div class="ph-row wrap" style="gap: 10px">
        <el-input
          v-model="query.q"
          placeholder="搜索合集名称"
          clearable
          style="max-width: 260px"
          @keyup.enter="load"
          @clear="load"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-checkbox v-model="query.onlyMissing" @change="load">只看有缺失的合集</el-checkbox>
        <span class="ph-muted" style="font-size: 12px">共 {{ total }} 个合集</span>
      </div>
    </div>

    <div v-if="loading" class="collection-grid">
      <div v-for="n in 8" :key="n" class="ph-card" style="overflow: hidden">
        <el-skeleton animated>
          <template #template>
            <el-skeleton-item variant="image" style="width: 100%; aspect-ratio: 16 / 9" />
            <div style="padding: 10px">
              <el-skeleton-item variant="text" style="width: 70%" />
              <el-skeleton-item variant="text" style="width: 40%; margin-top: 6px" />
            </div>
          </template>
        </el-skeleton>
      </div>
    </div>

    <div v-else-if="items.length" class="collection-grid">
      <div
        v-for="item in items"
        :key="item.id"
        class="collection-card"
        @click="$router.push(`/collections/${item.id}`)"
      >
        <div class="collection-cover">
          <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.name" loading="lazy" @error="$event.target.style.display = 'none'" />
          <div class="collection-cover-fallback">{{ item.name.slice(0, 2) }}</div>
          <span v-if="item.missingCount" class="collection-badge">缺 {{ item.missingCount }} 部</span>
          <span v-else-if="item.ownedCount" class="collection-badge done">已收全</span>
        </div>
        <div class="collection-meta">
          <div class="collection-name" :title="item.name">{{ item.name }}</div>
          <div class="collection-sub">
            <span>{{ item.ownedCount ?? 0 }} / {{ item.itemCount || item.ownedCount + item.missingCount }} 部已入库</span>
          </div>
          <div class="collection-bar">
            <div class="collection-bar-fill" :style="{ width: `${progressOf(item)}%` }" />
          </div>
        </div>
      </div>
    </div>

    <EmptyState
      v-else
      title="还没有合集数据"
      description="合集来自 TMDB 的电影系列信息。点「从本地电影补齐」扫描已入库电影的合集归属，或「拉取合集成员」刷新已有合集。"
    />

    <div v-if="totalPages > 1" class="ph-row" style="justify-content: center; margin-top: 20px">
      <el-pagination
        v-model:current-page="query.page"
        :page-size="query.pageSize"
        :total="total"
        layout="prev, pager, next"
        @current-change="load"
      />
    </div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  CircleCheck, Download, Film, Grid, InfoFilled, MagicStick, Refresh, Search, WarningFilled,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';

defineProps({
  /** 作为影视库 tab 内嵌时隐藏页面标题，改用一行紧凑操作按钮 */
  embedded: { type: Boolean, default: false },
});

const loading = ref(true);
const refreshing = ref(false);
const syncing = ref(false);
const items = ref([]);
const total = ref(0);
const totalPages = ref(1);
const stats = ref({ collections: 0, members: 0, owned: 0, missing: 0 });
const query = reactive({ q: '', page: 1, pageSize: 24, onlyMissing: false });

function progressOf(item) {
  const count = item.itemCount || (item.ownedCount || 0) + (item.missingCount || 0);
  if (!count) return 0;
  return Math.round(((item.ownedCount || 0) / count) * 100);
}

async function load() {
  loading.value = true;
  try {
    const [list, stat] = await Promise.all([
      api.movieCollections.list({ ...query, onlyMissing: query.onlyMissing ? 'true' : undefined }),
      api.movieCollections.stats(),
    ]);
    items.value = list.items;
    total.value = list.total;
    totalPages.value = list.totalPages;
    stats.value = stat;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

async function refreshAll() {
  refreshing.value = true;
  try {
    const result = await api.movieCollections.refreshAll();
    ElMessage.success(result.deduplicated ? '已有合集刷新任务在排队' : '已排队拉取合集成员，完成后自动刷新');
    setTimeout(load, 3000);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    refreshing.value = false;
  }
}

async function syncFromLibrary() {
  syncing.value = true;
  try {
    const result = await api.movieCollections.syncFromLibrary();
    ElMessage.success(
      result.deduplicated
        ? '已有补齐任务在排队，可在任务中心查看进度'
        : '已开始扫描本地电影并补齐合集归属，可在任务中心查看进度',
    );
    setTimeout(load, 4000);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    syncing.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.embedded-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.hint-bar {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  padding: 10px 13px;
  margin-bottom: 14px;
  border: 1px dashed var(--ph-accent);
  border-radius: 9px;
  background: var(--ph-accent-soft);
  color: var(--ph-text-2);
  font-size: 12px;
  line-height: 1.7;
}
.hint-bar .el-icon {
  color: var(--ph-accent);
  margin-top: 2px;
  flex: none;
}
.hint-text b {
  color: var(--ph-text);
}
.stat-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.collection-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 14px;
}
.collection-card {
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--ph-panel);
  cursor: pointer;
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.collection-card:hover {
  transform: translateY(-2px);
  border-color: var(--ph-accent);
}
.collection-cover {
  position: relative;
  aspect-ratio: 16 / 9;
  background: var(--ph-panel-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.collection-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  position: absolute;
  inset: 0;
}
.collection-cover-fallback {
  font-size: 22px;
  font-weight: 700;
  color: var(--ph-text-3);
  letter-spacing: 2px;
}
.collection-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  background: var(--ph-danger);
  color: #fff;
  font-size: 11px;
  border-radius: 6px;
  padding: 2px 7px;
}
.collection-badge.done {
  background: var(--ph-success, #2e7d32);
}
.collection-meta {
  padding: 10px 12px 12px;
}
.collection-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ph-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.collection-sub {
  font-size: 11.5px;
  color: var(--ph-text-3);
  margin-top: 4px;
}
.collection-bar {
  height: 4px;
  border-radius: 2px;
  background: var(--ph-border);
  margin-top: 8px;
  overflow: hidden;
}
.collection-bar-fill {
  height: 100%;
  background: var(--ph-accent);
  border-radius: 2px;
}
</style>
