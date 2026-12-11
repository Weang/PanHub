<template>
  <div>
    <PageHeader
      title="资源搜索"
      description="搜索 TMDB 影视条目，点进去查看详情；未入库的可直接「添加入库」，全自动搜索、筛选、转存并整理。"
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
          <span class="ph-card-title">
            <el-icon><Film /></el-icon>
            TMDB 匹配结果
          </span>
          <span class="ph-muted" style="font-size: 12px">共 {{ titles.length }} 条 · 点击进入影视详情</span>
        </div>
        <div class="ph-card-body">
          <div class="title-grid">
            <div
              v-for="item in titles"
              :key="`${item.type}-${item.tmdbId}`"
              class="title-card"
              @click="openTitle(item)"
            >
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
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Film, InfoFilled, Search, Setting } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';

const route = useRoute();
const router = useRouter();

const keyword = ref('');
const typeFilter = ref('');
const titles = ref([]);
const hasSearchedTitles = ref(false);
const searchingTitles = ref(false);
const tmdbConfigured = ref(false);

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

onMounted(async () => {
  await loadConfig();
  const q = route.query.q ? String(route.query.q) : '';
  const type = route.query.type ? String(route.query.type) : '';
  if (q) {
    keyword.value = q;
    typeFilter.value = type;
    await searchTitles();
  }
});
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
.search-row {
  display: flex;
  gap: 10px;
}
.search-row .el-input {
  flex: 1;
}
.title-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}
.title-card {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  background: var(--ph-panel);
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.title-card:hover {
  transform: translateY(-2px);
  border-color: var(--ph-accent);
}
.title-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  background: var(--ph-panel-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.title-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.title-cover-fallback {
  font-size: 18px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.title-type {
  position: absolute;
  top: 6px;
  left: 6px;
  font-size: 10px;
  border-radius: 4px;
  padding: 1px 6px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
}
.title-local {
  position: absolute;
  bottom: 6px;
  left: 6px;
  right: 6px;
  font-size: 10px;
  text-align: center;
  border-radius: 4px;
  padding: 2px 0;
  color: #fff;
}
.title-local.ok {
  background: var(--ph-success, #2e7d32);
}
.title-local.miss {
  background: var(--ph-danger);
}
.title-local.none {
  background: rgba(0, 0, 0, 0.55);
}
.title-meta {
  padding: 8px 10px 10px;
}
.title-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.title-sub {
  font-size: 11px;
  color: var(--ph-text-3);
  margin-top: 3px;
}
@media (max-width: 640px) {
  .search-row {
    flex-direction: column;
  }
}
</style>
