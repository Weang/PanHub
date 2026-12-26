<template>
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    width="min(720px, 94vw)"
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div v-if="loading" class="ph-muted" style="padding: 16px 0">加载缺失集…</div>
    <template v-else-if="seasons.length">
      <div class="supp-head">
        <div class="supp-tip ph-muted">
          默认勾选全部已播出缺失集（含中间漏掉的集），特别篇仅在本地已有特别篇时默认勾选；可按需取消，只会补齐勾选的集。
        </div>
        <div class="supp-tools">
          <el-checkbox
            :model-value="allChecked"
            :indeterminate="allIndeterminate"
            @change="toggleAll"
          >全选</el-checkbox>
        </div>
      </div>
      <div v-for="season in seasons" :key="season.seasonNumber" class="supp-season">
        <div class="supp-season-head" @click="toggleSeasonExpand(season.seasonNumber)">
          <div class="supp-season-cover">
            <img
              v-if="coverOf(season.seasonNumber)"
              :src="coverOf(season.seasonNumber)"
              :alt="seasonLabel(season.seasonNumber)"
              loading="lazy"
            />
            <div v-else class="supp-season-cover-fallback">{{ season.seasonNumber === 0 ? 'SP' : `S${season.seasonNumber}` }}</div>
          </div>
          <div class="supp-season-info">
            <div class="supp-season-title">
              <el-icon class="supp-season-arrow" :class="{ expanded: isSeasonExpanded(season.seasonNumber) }"><ArrowRight /></el-icon>
              <b>{{ seasonLabel(season.seasonNumber) }}</b>
              <span class="ph-muted">（{{ season.missing.length }} 集缺失）</span>
            </div>
            <div class="supp-season-progress ph-muted">已选 {{ seasonCheckedCount(season) }}/{{ season.missing.length }}</div>
          </div>
          <el-checkbox
            :model-value="isSeasonChecked(season)"
            :indeterminate="isSeasonIndeterminate(season)"
            @click.stop
            @change="toggleSeason(season, $event)"
          >
            全选
          </el-checkbox>
        </div>
        <div v-show="isSeasonExpanded(season.seasonNumber)" class="supp-episodes">
          <el-checkbox
            v-for="ep in season.missing"
            :key="ep.episodeNumber"
            :model-value="isEpisodeChecked(season.seasonNumber, ep.episodeNumber)"
            @change="toggleEpisode(season.seasonNumber, ep.episodeNumber, $event)"
          >
            <span class="supp-ep-code">{{ episodeCode(season.seasonNumber, ep.episodeNumber) }}</span>
            <span class="supp-ep-title" :title="ep.title || '未命名'">{{ ep.title || '未命名' }}</span>
            <span v-if="ep.transferPending" class="ph-chip warn supp-ep-pending">待刷新</span>
          </el-checkbox>
        </div>
      </div>
    </template>
    <EmptyState v-else title="没有可补的缺失集" description="该剧已播出的集都已入库，或尚未执行缺失检测。" />
    <template #footer>
      <span class="ph-muted" style="font-size: 14.5px; margin-right: auto; padding-right: 16px">
        已选 {{ selectedEpisodeCount }} 集
      </span>
      <el-button @click="$emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :disabled="!selectedEpisodeCount" :loading="submitting" @click="confirm">
        开始补齐
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowRight } from '@element-plus/icons-vue';
import EmptyState from './EmptyState.vue';
import { api } from '../api/index.js';
import { episodeCode } from '../utils/format.js';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  mediaItemId: { type: [Number, String], default: null },
  title: { type: String, default: '' },
  ruleId: { type: [Number, String], default: null },
  seasonCoverMap: { type: Object, default: () => ({}) },
});
const emit = defineEmits(['update:modelValue', 'submitted']);

const loading = ref(false);
const submitting = ref(false);
const seasons = ref([]);
const selectedEpisodes = ref(new Set());
const expandedSeasons = ref(new Set());

const dialogTitle = computed(() => (props.title ? `${props.title} · 选择要补齐的季集` : '选择要补齐的季集'));
const selectedEpisodeCount = computed(() => selectedEpisodes.value.size);
const totalEpisodeCount = computed(() => seasons.value.reduce((sum, season) => sum + season.missing.length, 0));
const allChecked = computed(
  () => totalEpisodeCount.value > 0 && selectedEpisodes.value.size >= totalEpisodeCount.value,
);
const allIndeterminate = computed(
  () => selectedEpisodes.value.size > 0 && selectedEpisodes.value.size < totalEpisodeCount.value,
);

function epKey(seasonNumber, episodeNumber) {
  return `${Number(seasonNumber)}:${Number(episodeNumber)}`;
}
function seasonLabel(seasonNumber) {
  return Number(seasonNumber) === 0 ? '特别篇' : `第 ${seasonNumber} 季`;
}
function coverOf(seasonNumber) {
  return props.seasonCoverMap?.[Number(seasonNumber)] || null;
}

/** 默认勾选全部已播出缺失集（含中间空洞，例如库里只有 1、3、已更新到 10 时勾选 2、4-10）；
 * 特别篇（S0）只有本地已有特别篇时才默认勾选，避免无特别篇的剧集默认去补 SP。 */
function defaultSelectedKeys(list) {
  const keys = new Set();
  for (const season of list) {
    if (Number(season.seasonNumber) === 0 && !(Number(season.availableEpisodeCount) > 0)) continue;
    for (const ep of season.missing || []) keys.add(epKey(season.seasonNumber, ep.episodeNumber));
  }
  return keys;
}

/** 全选：包含特别篇在内的全部可补缺失集 */
function allEpisodeKeys(list) {
  const keys = new Set();
  for (const season of list) {
    for (const ep of season.missing || []) keys.add(epKey(season.seasonNumber, ep.episodeNumber));
  }
  return keys;
}

async function load() {
  const id = Number(props.mediaItemId);
  if (!id) return;
  loading.value = true;
  seasons.value = [];
  selectedEpisodes.value = new Set();
  expandedSeasons.value = new Set();
  try {
    const result = await api.missing.detail(id);
    // 缺失集与「已转存待媒体库刷新」集都可勾选：后者仅做状态标记，仍支持重新补齐
    const list = (result.seasons || [])
      .map((season) => ({
        ...season,
        missing: [
          ...(season.missing || []),
          ...(season.pending || []).map((episode) => ({ ...episode, transferPending: true })),
        ].sort((a, b) => Number(a.episodeNumber) - Number(b.episodeNumber)),
      }))
      .filter((season) => season.missing.length);
    seasons.value = list;
    selectedEpisodes.value = defaultSelectedKeys(list);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.modelValue, props.mediaItemId],
  ([visible], previous) => {
    // immediate 首次执行时 previous 为 undefined，不能直接解构
    const prevVisible = Array.isArray(previous) ? previous[0] : false;
    if (visible && !prevVisible) load();
  },
  { immediate: true },
);

function isEpisodeChecked(seasonNumber, episodeNumber) {
  return selectedEpisodes.value.has(epKey(seasonNumber, episodeNumber));
}
function isSeasonExpanded(seasonNumber) {
  return expandedSeasons.value.has(Number(seasonNumber));
}
function toggleSeasonExpand(seasonNumber) {
  const next = new Set(expandedSeasons.value);
  const key = Number(seasonNumber);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedSeasons.value = next;
}
function seasonCheckedCount(season) {
  return season.missing.filter((episode) => isEpisodeChecked(season.seasonNumber, episode.episodeNumber)).length;
}
function isSeasonChecked(season) {
  return season.missing.length > 0 && season.missing.every((episode) => isEpisodeChecked(season.seasonNumber, episode.episodeNumber));
}
function isSeasonIndeterminate(season) {
  const count = seasonCheckedCount(season);
  return count > 0 && count < season.missing.length;
}
function toggleSeason(season, checked) {
  const next = new Set(selectedEpisodes.value);
  for (const episode of season.missing) {
    const key = epKey(season.seasonNumber, episode.episodeNumber);
    if (checked) next.add(key);
    else next.delete(key);
  }
  selectedEpisodes.value = next;
}
function toggleEpisode(seasonNumber, episodeNumber, checked) {
  const next = new Set(selectedEpisodes.value);
  const key = epKey(seasonNumber, episodeNumber);
  if (checked) next.add(key);
  else next.delete(key);
  selectedEpisodes.value = next;
}
function selectAll() {
  selectedEpisodes.value = allEpisodeKeys(seasons.value);
}
function clearAll() {
  selectedEpisodes.value = new Set();
}
function toggleAll(checked) {
  if (checked) selectAll();
  else clearAll();
}

async function confirm() {
  const mediaItemId = Number(props.mediaItemId);
  if (!mediaItemId || !selectedEpisodes.value.size || submitting.value) return;
  const bySeason = new Map();
  for (const key of selectedEpisodes.value) {
    const [season, episode] = key.split(':').map(Number);
    if (!bySeason.has(season)) bySeason.set(season, []);
    bySeason.get(season).push(episode);
  }
  const targets = [...bySeason.entries()].map(([seasonNumber, episodeNumbers]) => ({ seasonNumber, episodeNumbers }));
  submitting.value = true;
  try {
    // 追更检查与补缺失集共用同一接口、同一条后端任务链路；偏好统一从系统设置读取
    const result = await api.follow.supplementOneshot({
      mediaItemId,
      ...(props.ruleId ? { ruleId: Number(props.ruleId) } : {}),
      targets,
    });
    emit('update:modelValue', false);
    emit('submitted', result);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    submitting.value = false;
  }
}
</script>

<style scoped>
.supp-head {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  margin: 4px 0 14px;
}
.supp-tip {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  line-height: 1.5;
}
.supp-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 26px;
  padding-right: 13px;
  white-space: nowrap;
}
.supp-tools :deep(.el-checkbox) {
  height: 26px;
  margin-right: 0;
}
.supp-tools :deep(.el-checkbox__label) {
  font-size: 14px;
  padding-left: 8px;
}
/* 补缺失集选择弹窗 */
.supp-season {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  margin-bottom: 10px;
  overflow: hidden;
}
.supp-season-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  background: var(--ph-panel-2);
  cursor: pointer;
}
.supp-season-cover {
  width: 38px;
  height: 54px;
  border-radius: 6px;
  overflow: hidden;
  flex: none;
  background: var(--ph-panel-3);
}
.supp-season-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.supp-season-cover-fallback {
  width: 100%; height: 100%; display: grid; place-items: center;
  font-size: 13px; font-weight: 700; color: var(--ph-text-3);
}
.supp-season-info { flex: 1; min-width: 0; }
.supp-season-title { display: flex; align-items: center; gap: 6px; font-size: 15px; }
.supp-season-arrow { transition: transform 0.15s ease; }
.supp-season-arrow.expanded { transform: rotate(90deg); }
.supp-season-progress { font-size: 13.5px; margin-top: 2px; }
.supp-episodes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px;
  border-top: 1px solid var(--ph-border);
}
.supp-episodes :deep(.el-checkbox) { margin-right: 0; height: auto; align-items: flex-start; }
.supp-episodes :deep(.el-checkbox__input) { margin-top: 3px; }
.supp-episodes :deep(.el-checkbox__label) {
  display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; padding-left: 6px;
}
.supp-ep-code { font-family: var(--ph-mono); color: var(--ph-accent); font-weight: 600; flex: none; }
.supp-ep-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.supp-ep-pending { flex: none; }
</style>
