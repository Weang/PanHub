<template>
  <div>
    <PageHeader
      title="搜索"
      description="搜索影视条目查看在库情况，或搜索 PanSou 网盘资源、查看文件并一键转存。"
    >
      <template #actions>
        <router-link to="/cloud">
          <el-button size="small">网盘与转存</el-button>
        </router-link>
        <router-link to="/settings">
          <el-button size="small" :icon="Setting">设置</el-button>
        </router-link>
      </template>
    </PageHeader>

    <!-- 搜索模式切换：影视 / PanSou 资源 -->
    <div class="mode-tabs">
      <button type="button" class="mode-tab" :class="{ 'is-active': mode === 'title' }" @click="switchMode('title')">
        <span class="mode-mark">影</span>
        <span class="mode-text"><b>搜索影视</b><small>TMDB 条目 · 跳详情看在库情况</small></span>
      </button>
      <button type="button" class="mode-tab" :class="{ 'is-active': mode === 'resource' }" @click="switchMode('resource')">
        <span class="mode-mark res">资</span>
        <span class="mode-text"><b>搜索 PanSou 资源</b><small>网盘资源 · 查看文件 / 一键转存</small></span>
      </button>
    </div>

    <!-- ============ 影视搜索 ============ -->
    <template v-if="mode === 'title'">
      <div v-if="!tmdbConfigured" class="ph-card pad notice-block">
        <el-icon :size="18"><InfoFilled /></el-icon>
        <div>
          <strong>还没有配置 TMDB</strong>
          <p class="ph-muted">
            搜索按 TMDB 影视条目进行，需要先配置 TMDB API Key。
            请到「系统设置 → 元数据（TMDB）」填写后返回。
          </p>
          <router-link to="/settings"><el-button size="small" type="primary">去配置</el-button></router-link>
        </div>
      </div>

      <template v-else>
        <div class="ph-card pad">
          <div class="search-row">
            <el-input
              v-model="keyword"
              placeholder="搜索影视名称，例如：沙丘 / 三体 / 飞驰人生"
              size="large"
              clearable
              @keyup.enter="searchTitles"
            >
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>
            <el-select v-model="typeFilter" size="large" style="width: 120px" @change="searchTitles">
              <el-option label="全部" value="" />
              <el-option label="电影" value="movie" />
              <el-option label="电视剧" value="series" />
            </el-select>
            <el-button type="primary" size="large" :loading="searchingTitles" @click="searchTitles">搜索</el-button>
          </div>
        </div>

        <div v-if="searchingTitles" class="ph-card pad" style="margin-top: 14px">
          <el-skeleton :rows="4" animated />
        </div>

        <section v-else-if="titles.length" class="ph-card" style="margin-top: 14px">
          <div class="ph-card-head">
            <span class="ph-card-title"><el-icon><Film /></el-icon>TMDB 匹配结果</span>
            <span class="ph-muted" style="font-size: 12px">共 {{ titles.length }} 条 · 点击进入影视详情</span>
          </div>
          <div class="ph-card-body">
            <div class="title-grid">
              <div v-for="item in titles" :key="`${item.type}-${item.tmdbId}`" class="title-card" @click="openTitle(item)">
                <div class="title-cover">
                  <img
                    v-if="item.posterUrl"
                    :src="item.posterUrl"
                    :alt="item.title"
                    loading="lazy"
                    @error="$event.target.style.display = 'none'"
                  />
                  <div class="title-cover-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
                  <span class="title-type">{{ item.type === 'movie' ? '电影' : '剧集' }}</span>
                  <span v-if="item.local" class="title-local" :class="item.local.missingEpisodeCount ? 'miss' : 'ok'">
                    {{ item.local.missingEpisodeCount ? `本地缺 ${item.local.missingEpisodeCount} 集` : '本地已有' }}
                  </span>
                  <span v-else class="title-local none">未入库</span>
                </div>
                <div class="title-meta">
                  <div class="title-name" :title="item.title">{{ item.title }}</div>
                  <div class="title-sub">{{ item.year || '年份未知' }}<template v-if="item.rating"> · ★ {{ item.rating.toFixed(1) }}</template></div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <EmptyState
          v-if="!searchingTitles && hasSearchedTitles && !titles.length"
          :icon="Search"
          title="TMDB 没有匹配的影视"
          description="换个片名试试，或去掉年份/季数等额外信息。"
        />

        <div v-if="!hasSearchedTitles" class="ph-card pad hint-block">
          <el-icon :size="18"><InfoFilled /></el-icon>
          <div>
            <strong>搜索 → 详情 → 添加入库</strong>
            <p class="ph-muted">
              点开任意条目进入影视详情：本地已有会直接跳到本地条目；本地没有则显示「添加入库」，
              可选择一个网盘后全自动完成搜索、筛选、转存临时目录、整理重命名与移动。
            </p>
          </div>
        </div>
      </template>
    </template>

    <!-- ============ PanSou 资源搜索 ============ -->
    <template v-else>
      <div class="ph-card pad">
        <div class="search-row">
          <el-input
            v-model="resKeyword"
            placeholder="搜索网盘资源，例如：沙丘 2021 1080p"
            size="large"
            clearable
            @keyup.enter="searchResources"
          >
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-button type="primary" size="large" :loading="searchingResources" @click="searchResources">搜索资源</el-button>
        </div>
        <div class="ph-muted" style="font-size: 12px; margin-top: 8px">
          通过 PanSou 搜索网盘分享；搜到的资源可查看文件清单并一键转存到网盘。需配置 PanSou 与夸克 Cookie。
        </div>
      </div>

      <div v-if="searchingResources" class="ph-card pad" style="margin-top: 14px">
        <el-skeleton :rows="5" animated />
      </div>

      <section v-else-if="resources.length" class="ph-card" style="margin-top: 14px">
        <div class="ph-card-head">
          <span class="ph-card-title"><el-icon><Tickets /></el-icon>PanSou 资源</span>
          <span class="ph-muted" style="font-size: 12px">共 {{ resources.length }} 条</span>
        </div>
        <div class="ph-card-body">
          <article v-for="item in resources" :key="item.id" class="res-row">
            <div class="res-main">
              <div class="res-title">{{ item.title }}</div>
              <div class="res-sub">
                <span class="ph-chip">{{ cloudLabel(item.cloudType) }}</span>
                <span v-if="item.resolution" class="ph-chip accent">{{ item.resolution }}</span>
                <span v-if="item.sizeBytes" class="ph-chip">{{ formatBytes(item.sizeBytes) }}</span>
                <span v-if="item.seasonRange" class="ph-chip">{{ item.seasonRange }}</span>
                <span v-if="item.episodeRange" class="ph-chip">{{ item.episodeRange }}</span>
                <span v-if="item.favorited" class="ph-chip success">已收藏</span>
              </div>
            </div>
            <div class="res-actions">
              <el-button size="small" :loading="filesLoadingId === item.id" @click="viewFiles(item)">查看文件</el-button>
              <el-button size="small" type="primary" plain :loading="transferringId === item.id" @click="transferOne(item)">一键转存</el-button>
              <el-button size="small" link @click="toggleFavorite(item)">{{ item.favorited ? '取消收藏' : '收藏' }}</el-button>
            </div>
          </article>
        </div>
      </section>

      <EmptyState
        v-else-if="hasSearchedResources"
        :icon="Search"
        title="没有搜到资源"
        description="换个关键词试试，或检查 PanSou 配置。"
      />

      <div v-if="!hasSearchedResources" class="ph-card pad hint-block">
        <el-icon :size="18"><InfoFilled /></el-icon>
        <div>
          <strong>查看文件 / 一键转存</strong>
          <p class="ph-muted">
            「查看文件」读取夸克分享里的实际文件清单；「一键转存」把整条分享转存到网盘默认转存目录。
            转存结果可在「网盘管理 → 转存记录」查看。
          </p>
        </div>
      </div>
    </template>

    <!-- 文件清单抽屉 -->
    <el-drawer v-model="filesVisible" :title="filesTitle" size="min(560px, 92vw)">
      <div v-if="filesLoading" class="ph-muted" style="padding: 12px 0">读取分享文件清单…</div>
      <template v-else-if="filesData">
        <div class="ph-row wrap" style="gap: 6px; margin-bottom: 12px">
          <span class="ph-chip accent">{{ filesData.title || '分享文件' }}</span>
          <span class="ph-chip">{{ filesData.fileCount ?? filesData.files.length }} 个顶层条目</span>
        </div>
        <div v-if="!filesData.files.length" class="ph-muted">分享里没有文件。</div>
        <div v-for="(file, index) in filesData.files" :key="index" class="file-row">
          <el-icon><component :is="file.isDir ? Folder : Document" /></el-icon>
          <span class="file-name" :title="file.name">{{ file.name }}</span>
          <span v-if="file.size" class="ph-muted">{{ formatBytes(file.size) }}</span>
        </div>
      </template>
      <EmptyState v-else title="无法读取文件" :description="filesError || '该资源可能不是夸克分享，或 Cookie 未配置。'" />
    </el-drawer>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  Document, Film, Folder, InfoFilled, Search, Setting, Tickets,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { formatBytes } from '../utils/format.js';

const route = useRoute();
const router = useRouter();

const mode = ref(route.query.mode === 'resource' ? 'resource' : 'title');
const keyword = ref('');
const typeFilter = ref('');
const titles = ref([]);
const hasSearchedTitles = ref(false);
const searchingTitles = ref(false);
const tmdbConfigured = ref(false);

const resKeyword = ref('');
const resources = ref([]);
const hasSearchedResources = ref(false);
const searchingResources = ref(false);
const transferringId = ref(null);

const filesVisible = ref(false);
const filesLoading = ref(false);
const filesLoadingId = ref(null);
const filesData = ref(null);
const filesError = ref('');
const filesTitle = ref('文件清单');

function cloudLabel(type) {
  return { quark: '夸克', uc: 'UC', p115: '115', p123: '123', guangya: '光鸭', tianyi: '天翼' }[type] || type || '未知';
}

async function loadConfig() {
  try {
    const settings = await api.settings.list();
    const item = (settings || []).find((entry) => entry.key === 'tmdb.apiKey');
    // secret 类型的 value 恒为空，必须看 configured
    tmdbConfigured.value = item?.type === 'secret' ? Boolean(item.configured) : Boolean(item?.value);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

function switchMode(next) {
  mode.value = next;
  router.replace({ path: '/search', query: next === 'resource' ? { mode: 'resource' } : {} });
}

async function searchTitles() {
  const q = keyword.value.trim();
  if (!q) {
    ElMessage.warning('请输入影视名称');
    return;
  }
  searchingTitles.value = true;
  try {
    const result = await api.resources.tmdbSearch({ q, type: typeFilter.value || undefined });
    titles.value = result.items || [];
    hasSearchedTitles.value = true;
    if (!titles.value.length) ElMessage.info('TMDB 没有返回结果');
  } catch (error) {
    ElMessage.error(error.message);
    titles.value = [];
  } finally {
    searchingTitles.value = false;
  }
}

/** 点击结果：本地有 → 本地详情；本地没有 → TMDB 详情（带「添加入库」） */
function openTitle(item) {
  if (item.local?.mediaItemId) {
    router.push(`/media/${item.local.mediaItemId}`);
    return;
  }
  router.push(`/media/tmdb/${item.type}/${item.tmdbId}`);
}

async function searchResources() {
  const q = resKeyword.value.trim();
  if (!q) {
    ElMessage.warning('请输入资源关键词');
    return;
  }
  searchingResources.value = true;
  try {
    const result = await api.resources.search({ keyword: q });
    resources.value = result.items || result.resources || [];
    hasSearchedResources.value = true;
    if (!resources.value.length) ElMessage.info('PanSou 没有返回结果');
  } catch (error) {
    ElMessage.error(error.message);
    resources.value = [];
  } finally {
    searchingResources.value = false;
  }
}

async function viewFiles(item) {
  if (filesLoadingId.value) return;
  filesLoadingId.value = item.id;
  filesVisible.value = true;
  filesLoading.value = true;
  filesData.value = null;
  filesError.value = '';
  filesTitle.value = `${item.title || '资源'} · 文件清单`;
  try {
    filesData.value = await api.resources.files(item.id);
  } catch (error) {
    filesError.value = error.message;
    ElMessage.error(error.message);
  } finally {
    filesLoading.value = false;
    filesLoadingId.value = null;
  }
}

async function transferOne(item) {
  if (transferringId.value) return;
  transferringId.value = item.id;
  try {
    const result = await api.transfers.create({ items: [{ resourceId: item.id }] });
    const created = result.transfers?.length || 0;
    if (created) ElMessage.success('转存任务已创建，可在「网盘管理 → 转存记录」查看');
    else ElMessage.info(result.rejected?.[0]?.reason || '没有可转存的资源');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    transferringId.value = null;
  }
}

async function toggleFavorite(item) {
  try {
    const result = await api.resources.favorite(item.id, !item.favorited);
    item.favorited = Boolean(result.favorited ?? !item.favorited);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

onMounted(async () => {
  await loadConfig();
  const q = route.query.q ? String(route.query.q) : '';
  if (mode.value === 'resource') {
    if (q) {
      resKeyword.value = q;
      await searchResources();
    }
    return;
  }
  const type = route.query.type ? String(route.query.type) : '';
  if (q) {
    keyword.value = q;
    typeFilter.value = type;
    await searchTitles();
  }
});
</script>

<style scoped>
.mode-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.mode-tab {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 16px;
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel);
  color: var(--ph-text);
  text-align: left;
  cursor: pointer;
  box-shadow: var(--ph-shadow-sm);
  transition: border-color 0.16s ease, transform 0.16s ease;
}
.mode-tab:hover { transform: translateY(-2px); border-color: var(--ph-accent); }
.mode-tab.is-active { border-color: var(--ph-accent); background: var(--ph-accent-soft); }
.mode-mark {
  width: 38px; height: 38px; flex: none; border-radius: 10px;
  display: grid; place-items: center; color: #fff;
  font-size: 16px; font-weight: 800;
  background: linear-gradient(135deg, #1b3fa8, #3d6bff);
}
.mode-mark.res { background: linear-gradient(135deg, #a8671b, #ff9f3d); }
.mode-text { display: flex; flex-direction: column; min-width: 0; }
.mode-text b { font-size: 15px; font-weight: 700; }
.mode-text small { margin-top: 2px; font-size: 11.5px; color: var(--ph-text-3); }

.notice-block,
.hint-block { display: flex; gap: 12px; align-items: flex-start; font-size: 13px; }
.notice-block p,
.hint-block p { margin: 6px 0 10px; font-size: 12.5px; line-height: 1.7; }
.search-row { display: flex; gap: 10px; }
.search-row .el-input { flex: 1; }
.title-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
.title-card {
  border: 1px solid var(--ph-border); border-radius: 10px; overflow: hidden;
  cursor: pointer; background: var(--ph-panel);
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.title-card:hover { transform: translateY(-2px); border-color: var(--ph-accent); }
.title-cover {
  position: relative; aspect-ratio: 2 / 3; background: var(--ph-panel-2);
  display: flex; align-items: center; justify-content: center; overflow: hidden;
}
.title-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.title-cover-fallback { font-size: 18px; font-weight: 700; color: var(--ph-text-3); }
.title-type {
  position: absolute; top: 6px; left: 6px; font-size: 10px;
  border-radius: 4px; padding: 1px 6px; background: rgba(0,0,0,.6); color: #fff;
}
.title-local {
  position: absolute; bottom: 6px; left: 6px; right: 6px; font-size: 10px;
  text-align: center; border-radius: 4px; padding: 2px 0; color: #fff;
}
.title-local.ok { background: var(--ph-success, #2e7d32); }
.title-local.miss { background: var(--ph-danger); }
.title-local.none { background: rgba(0,0,0,.55); }
.title-meta { padding: 8px 10px 10px; }
.title-name { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.title-sub { font-size: 11px; color: var(--ph-text-3); margin-top: 3px; }

.res-row {
  display: flex; align-items: center; gap: 14px;
  padding: 12px 0; border-bottom: 1px solid var(--ph-border);
}
.res-row:last-child { border-bottom: none; }
.res-main { flex: 1; min-width: 0; }
.res-title { font-size: 13.5px; font-weight: 600; word-break: break-all; }
.res-sub { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.res-actions { display: flex; gap: 6px; flex: none; }
.file-row {
  display: flex; align-items: center; gap: 9px;
  padding: 9px 0; border-bottom: 1px solid var(--ph-border); font-size: 12.5px;
}
.file-row:last-child { border-bottom: none; }
.file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 640px) {
  .search-row { flex-direction: column; }
  .res-row { flex-direction: column; align-items: flex-start; }
}
</style>
