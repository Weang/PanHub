<template>
  <div>
    <div class="ph-row" style="margin-bottom: 14px">
      <el-button text @click="$router.back()">
        <el-icon><Back /></el-icon>
        <span>返回</span>
      </el-button>
      <span class="ph-muted" style="font-size: 12px">影视详情</span>
    </div>

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="8" animated />
    </div>

    <template v-else-if="detail">
      <section class="ph-card detail-head">
        <div class="detail-poster">
          <img v-if="detail.item.posterUrl && !posterFailed" :src="detail.item.posterUrl" :alt="detail.item.title" @error="posterFailed = true" />
          <div v-else class="poster-fallback" style="position: absolute; inset: 0">{{ initials }}</div>
        </div>
        <div class="detail-info">
          <h1 class="detail-title">{{ detail.item.title }}</h1>
          <div class="detail-sub">
            <template v-if="detail.item.originalTitle && detail.item.originalTitle !== detail.item.title">
              {{ detail.item.originalTitle }} ·
            </template>
            {{ detail.item.year || '年份未知' }} · {{ detail.item.type === 'movie' ? '电影' : '电视剧' }}
            <template v-if="detail.item.runtimeMinutes"> · {{ detail.item.runtimeMinutes }} 分钟</template>
          </div>

          <div class="detail-tags">
            <span class="ph-chip accent">{{ detail.item.type === 'movie' ? '电影' : '剧集' }}</span>
            <span v-if="detail.item.rating" class="ph-chip warn">★ {{ detail.item.rating.toFixed(1) }}</span>
            <span v-if="detail.item.tmdbId" class="ph-chip">TMDB {{ detail.item.tmdbId }}</span>
            <span v-if="detail.item.imdbId" class="ph-chip">IMDb {{ detail.item.imdbId }}</span>
            <span v-for="genre in detail.item.genres" :key="genre" class="ph-chip">{{ genre }}</span>
            <span v-if="detail.item.tmdbStatus" class="ph-chip accent">{{ detail.item.tmdbStatus }}</span>
            <span v-if="detail.item.metadataState !== 'matched'" class="ph-chip warn">未匹配 TMDB</span>
            <span
              v-else-if="detail.item.type === 'series' && detail.item.missingEpisodeCount !== null"
              class="ph-chip"
              :class="detail.item.missingEpisodeCount ? 'danger' : 'success'"
            >
              {{ detail.item.missingEpisodeCount ? `缺 ${detail.item.missingEpisodeCount} 集` : '已完整' }}
              <template v-if="detail.item.completeness !== null">
                · {{ Math.round(detail.item.completeness * 100) }}%
              </template>
            </span>
            <span v-for="source in uniqueSources" :key="source.id" class="ph-chip">
              {{ source.serverName }} · {{ source.libraryName || '未知库' }}
            </span>
          </div>

          <p v-if="detail.overview" class="detail-overview">{{ detail.overview }}</p>
          <p v-else class="detail-overview ph-muted">媒体服务器没有提供简介。</p>

          <div class="detail-stats">
            <div v-if="detail.item.type === 'series'" class="detail-stat">
              <b>{{ detail.seasons.length }}</b><span>季</span>
            </div>
            <div v-if="detail.item.type === 'series'" class="detail-stat">
              <b>{{ detail.item.episodeCount }}</b><span>已入库集数</span>
            </div>
            <div v-if="detail.item.type === 'series' && detail.item.airedEpisodeCount" class="detail-stat">
              <b>{{ detail.item.airedEpisodeCount }}</b><span>已播出集数</span>
            </div>
            <div v-if="detail.item.type === 'series' && detail.item.missingEpisodeCount" class="detail-stat">
              <b class="danger-text">{{ detail.item.missingEpisodeCount }}</b><span>缺失集数</span>
            </div>
            <div class="detail-stat"><b>{{ detail.fileCount }}</b><span>媒体文件</span></div>
            <div class="detail-stat"><b>{{ detail.fileGroups.length }}</b><span>台服务器有文件</span></div>
          </div>
        </div>
      </section>

      <div v-if="detail.item.type === 'series'" class="notice" style="margin-top: 14px">
        <el-icon><InfoFilled /></el-icon>
        <span v-if="detail.item.metadataState === 'matched'">
          已用 TMDB 的完整剧集与播出日期做对比：已播出 <b>{{ detail.item.airedEpisodeCount }}</b> 集，
          入库 <b>{{ detail.item.availableAiredEpisodeCount }}</b> 集，缺失
          <b :class="detail.item.missingEpisodeCount ? 'danger-text' : ''">{{ detail.item.missingEpisodeCount }}</b> 集。
          未播出的集不计入缺失。
          <router-link v-if="detail.item.missingEpisodeCount" to="/missing" class="link">查看缺失清单</router-link>
        </span>
        <span v-else>
          该条目还没有匹配到 TMDB，无法判断哪些集缺失。季与集只显示媒体服务器实际入库的内容。
          <el-button size="small" type="primary" link :loading="scanning" @click="scanMetadata">立即匹配 TMDB</el-button>
        </span>
      </div>

      <section v-if="detail.item.type === 'series'" class="ph-card" style="margin-top: 18px">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><VideoCamera /></el-icon>
            季与集
          </span>
          <span class="ph-muted" style="font-size: 12px">
            {{ seasons.length }} 季 · {{ totalEpisodes }} 集已入库
            <template v-if="detail.item.missingEpisodeCount"> · <b class="danger-text">缺 {{ detail.item.missingEpisodeCount }} 集</b></template>
          </span>
        </div>
        <div class="ph-card-body">
          <div v-if="!seasons.length" class="ph-muted">该剧集还没有季/集数据，请先同步媒体服务器。</div>
          <template v-else>
            <div class="season-tabs">
              <button
                v-for="season in seasons"
                :key="season.seasonNumber"
                type="button"
                class="season-tab"
                :class="{ 'is-active': season.seasonNumber === selectedSeason }"
                @click="selectSeason(season.seasonNumber)"
              >
                <span class="season-name">{{ seasonLabel(season.seasonNumber) }}</span>
                <span class="season-count">
                  {{ season.availableEpisodeCount }}/{{ season.airedEpisodeCount || season.knownEpisodeCount }}
                </span>
                <span v-if="season.missingEpisodeCount" class="season-missing">缺 {{ season.missingEpisodeCount }}</span>
              </button>
            </div>

            <div v-if="episodesLoading" class="ph-muted" style="padding: 20px 0">加载集列表中…</div>
            <div v-else-if="episodes.length" class="episode-grid" style="margin-top: 14px">
              <div
                v-for="episode in episodes"
                :key="episode.id"
                class="episode-cell"
                :class="`state-${episode.status}`"
                @click="openEpisode(episode)"
              >
                <div class="episode-code">{{ episodeCode(episode.seasonNumber, episode.episodeNumber) }}</div>
                <div class="episode-name" :title="episode.title">{{ episode.title || '未命名' }}</div>
                <div class="episode-state">
                  <span class="ph-dot" :class="statusDot(episode.status)" style="width: 6px; height: 6px" />
                  {{ statusLabel(episode) }}
                </div>
              </div>
            </div>
            <div v-else class="ph-muted" style="padding: 16px 0">
              该季还没有任何集记录。可能是服务器上确实没有，或尚未同步 / 未匹配 TMDB。
            </div>
          </template>
        </div>
      </section>

      <section v-else class="ph-card" style="margin-top: 18px">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Files /></el-icon>
            文件信息
          </span>
          <span class="ph-muted" style="font-size: 12px">按服务器分组</span>
        </div>
        <div class="ph-card-body">
          <div v-if="!detail.fileGroups.length" class="ph-muted">没有文件记录。</div>
          <div v-for="group in detail.fileGroups" :key="group.serverId" class="file-group">
            <div class="ph-row" style="gap: 8px; margin-bottom: 8px">
              <span class="ph-chip accent">{{ group.serverName }}</span>
              <span class="ph-muted" style="font-size: 12px">{{ group.libraryName || '未知库' }} · {{ group.serverType }}</span>
            </div>
            <el-table :data="group.files" size="small">
              <el-table-column label="路径" min-width="260">
                <template #default="{ row }">
                  <span class="ph-mono" style="word-break: break-all">{{ row.path || '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="分辨率" width="90">
                <template #default="{ row }"><span class="ph-chip">{{ row.resolution || '未知' }}</span></template>
              </el-table-column>
              <el-table-column label="编码" width="110">
                <template #default="{ row }">{{ row.videoCodec || '未知' }} / {{ row.audioCodec || '未知' }}</template>
              </el-table-column>
              <el-table-column label="大小" width="100" align="right">
                <template #default="{ row }">{{ formatBytes(row.sizeBytes) }}</template>
              </el-table-column>
              <el-table-column label="入库时间" width="150">
                <template #default="{ row }"><span class="ph-muted">{{ formatDateTime(row.addedAt) }}</span></template>
              </el-table-column>
            </el-table>
          </div>
        </div>
      </section>

      <section class="ph-card" style="margin-top: 18px">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Connection /></el-icon>
            服务器来源
          </span>
        </div>
        <div class="ph-card-body">
          <el-table :data="detail.sources" size="small">
            <el-table-column label="服务器" min-width="150">
              <template #default="{ row }">
                <span class="ph-dot" :class="row.serverStatus" style="margin-right: 6px" />
                {{ row.serverName }}
              </template>
            </el-table-column>
            <el-table-column prop="libraryName" label="媒体库" min-width="140" />
            <el-table-column label="条目类型" width="110">
              <template #default="{ row }">
                <span class="ph-chip">{{ sourceTypeLabel(row.itemType) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="外部 ID" min-width="180">
              <template #default="{ row }"><span class="ph-mono">{{ row.externalId }}</span></template>
            </el-table-column>
          </el-table>
        </div>
      </section>
    </template>

    <el-drawer v-model="episodeDrawer" :title="drawerTitle" size="min(520px, 92vw)">
      <template v-if="activeEpisode">
        <div class="ph-row wrap" style="gap: 6px; margin-bottom: 12px">
          <span class="ph-chip accent">{{ episodeCode(activeEpisode.seasonNumber, activeEpisode.episodeNumber) }}</span>
          <span v-if="activeEpisode.airDate" class="ph-chip">播出 {{ activeEpisode.airDate.slice(0, 10) }}</span>
          <span v-if="activeEpisode.runtimeMinutes" class="ph-chip">{{ activeEpisode.runtimeMinutes }} 分钟</span>
          <span class="ph-chip" :class="{ danger: activeEpisode.status === 'missing', success: activeEpisode.status === 'available' }">
            {{ STATUS_TEXT[activeEpisode.status] || '状态未知' }}
          </span>
        </div>
        <p v-if="activeEpisode.overview" class="ph-muted" style="font-size: 13px; line-height: 1.7">
          {{ activeEpisode.overview }}
        </p>
        <div class="ph-divider" />
        <strong style="font-size: 13px">入库文件</strong>
        <div v-if="!activeEpisode.availability.length" class="ph-muted" style="font-size: 12.5px; margin-top: 8px">
          没有任何媒体服务器入库这一集。
        </div>
        <div v-for="file in activeEpisode.availability" :key="`${file.serverId}-${file.externalItemId}`" class="file-item">
          <div class="ph-row" style="gap: 8px">
            <span class="ph-chip accent">{{ file.serverName }}</span>
            <span class="ph-chip">{{ file.resolution || '分辨率未知' }}</span>
            <span class="ph-chip">{{ file.videoCodec || '编码未知' }}</span>
            <span class="ph-chip">{{ formatBytes(file.sizeBytes) }}</span>
          </div>
          <div class="ph-mono" style="margin-top: 6px; font-size: 11.5px; color: var(--ph-text-3); word-break: break-all">
            {{ file.path || '服务器未返回路径' }}
          </div>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Back, Connection, Files, InfoFilled, VideoCamera } from '@element-plus/icons-vue';
import { api } from '../api/index.js';
import { episodeCode, formatBytes, formatDateTime, seasonLabel } from '../utils/format.js';

const route = useRoute();
const loading = ref(true);
const detail = ref(null);
const posterFailed = ref(false);
const selectedSeason = ref(null);
const episodes = ref([]);
const episodesLoading = ref(false);
const episodeDrawer = ref(false);
const activeEpisode = ref(null);

const seasons = computed(() => detail.value?.seasons || []);
const totalEpisodes = computed(() => seasons.value.reduce((sum, season) => sum + (season.availableEpisodeCount || 0), 0));
const uniqueSources = computed(() => {
  const seen = new Map();
  for (const source of detail.value?.sources || []) {
    if (!seen.has(source.serverId)) seen.set(source.serverId, source);
  }
  return [...seen.values()];
});
const initials = computed(() => String(detail.value?.item?.title || '?').replace(/\s+/g, '').slice(0, 4));
const scanning = ref(false);

const STATUS_TEXT = {
  available: '已入库',
  missing: '已播出 · 缺失',
  unaired: '尚未播出',
  special: '特别篇',
  unknown: '播出状态未知',
};
const STATUS_DOT = { available: 'online', missing: 'offline', unaired: 'unknown', special: 'unknown', unknown: 'unknown' };

function statusLabel(episode) {
  if (episode.status === 'available') return `${episode.availability.length} 台服务器已有`;
  return STATUS_TEXT[episode.status] || '状态未知';
}

function statusDot(status) {
  return STATUS_DOT[status] || 'unknown';
}

async function scanMetadata() {
  scanning.value = true;
  try {
    await api.metadata.scan({ force: true, ids: [detail.value.item.id] });
    const { ElMessage } = await import('element-plus');
    ElMessage.success('已排队匹配 TMDB，完成后自动刷新');
  } catch (error) {
    const { ElMessage } = await import('element-plus');
    ElMessage.error(error.message);
  } finally {
    scanning.value = false;
  }
}

const drawerTitle = computed(() => {
  if (!activeEpisode.value) return '剧集详情';
  return `${activeEpisode.value.title || '未命名'} · ${episodeCode(activeEpisode.value.seasonNumber, activeEpisode.value.episodeNumber)}`;
});

function sourceTypeLabel(type) {
  return { movie: '电影', series: '剧集', season: '季', episode: '单集' }[type] || type;
}

async function loadEpisodes(seasonNumber) {
  if (!seasonNumber && seasonNumber !== 0) return;
  episodesLoading.value = true;
  try {
    const result = await api.media.episodes(detail.value.item.id, seasonNumber);
    episodes.value = result.episodes;
  } catch (error) {
    ElMessage.error(error.message);
    episodes.value = [];
  } finally {
    episodesLoading.value = false;
  }
}

function selectSeason(seasonNumber) {
  selectedSeason.value = seasonNumber;
  loadEpisodes(seasonNumber);
}

function openEpisode(episode) {
  activeEpisode.value = episode;
  episodeDrawer.value = true;
}

async function load() {
  loading.value = true;
  posterFailed.value = false;
  try {
    const result = await api.media.detail(route.params.id);
    detail.value = result;
    if (result.item.type === 'series' && result.seasons.length) {
      selectedSeason.value = result.seasons[0].seasonNumber;
      await loadEpisodes(result.seasons[0].seasonNumber);
    }
  } catch (error) {
    ElMessage.error(error.message);
    detail.value = null;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch(() => route.params.id, load);
</script>

<style scoped>
.danger-text {
  color: var(--ph-danger);
}
.link {
  color: var(--ph-accent);
  margin-left: 6px;
}
.season-missing {
  font-size: 10.5px;
  color: var(--ph-danger);
  background: var(--ph-danger-soft);
  border-radius: 4px;
  padding: 1px 5px;
}
.notice {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  font-size: 12.5px;
  color: var(--ph-text-2);
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-border-strong);
  border-radius: 10px;
  padding: 11px 14px;
  line-height: 1.65;
}
.notice b {
  color: var(--ph-text);
}
.season-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ph-border);
}
.season-tab {
  border: 1px solid var(--ph-border);
  background: var(--ph-panel);
  border-radius: 9px;
  padding: 7px 14px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  transition: all 0.15s ease;
  color: var(--ph-text-2);
  font-size: 13px;
}
.season-tab:hover {
  border-color: var(--ph-accent);
  color: var(--ph-accent);
}
.season-tab.is-active {
  background: var(--ph-accent-soft);
  border-color: var(--ph-accent);
  color: var(--ph-accent);
  font-weight: 600;
}
.season-count {
  font-size: 11px;
  font-family: var(--ph-mono);
  opacity: 0.8;
}
.file-group + .file-group {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px dashed var(--ph-border);
}
.file-item {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  padding: 10px 12px;
  margin-top: 8px;
  background: var(--ph-panel-2);
}
.episode-cell.state-missing {
  border-style: dashed;
  border-color: var(--ph-danger);
  background: var(--ph-danger-soft);
}
.episode-cell.state-missing .episode-code {
  color: var(--ph-danger);
}
.episode-cell.state-missing .episode-state {
  color: var(--ph-danger);
}
.episode-cell.state-unaired {
  opacity: 0.62;
  border-style: dashed;
  background: transparent;
}
.episode-cell.state-special {
  border-color: var(--ph-warn);
}
.episode-cell.state-unknown .episode-state {
  color: var(--ph-text-3);
}
</style>
