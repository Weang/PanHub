<script setup>
import { ref, computed } from 'vue';
import { formatBytes } from '../utils/format.js';

const props = defineProps({
  details: { type: Array, default: () => [] },
});

const dialogVisible = ref(false);
const showAll = ref(false);
const MAX = 20;
// 按季集排序：季号升序 → 集号升序；季集未知（电影/未识别）的排在最后
const sorted = computed(() => [...props.details].sort((a, b) => {
  const sa = a.seasonNumber == null ? Number.MAX_SAFE_INTEGER : Number(a.seasonNumber);
  const sb = b.seasonNumber == null ? Number.MAX_SAFE_INTEGER : Number(b.seasonNumber);
  if (sa !== sb) return sa - sb;
  const ea = a.episodeNumber == null ? Number.MAX_SAFE_INTEGER : Number(a.episodeNumber);
  const eb = b.episodeNumber == null ? Number.MAX_SAFE_INTEGER : Number(b.episodeNumber);
  return ea - eb;
}));
const visible = computed(() => (showAll.value ? sorted.value : sorted.value.slice(0, MAX)));
const aiCount = computed(() => props.details.filter((d) => d.source === 'ai').length);
const shortPath = (p) => {
  const parts = String(p || '').split('/');
  return parts.length <= 3 ? parts.join('/') : '…/' + parts.slice(-3).join('/');
};
const open = () => { dialogVisible.value = true; };
</script>

<template>
  <div v-if="details.length" class="transfer-detail">
    <el-button size="small" @click="open">
      转存详情（{{ details.length }} 个文件）
    </el-button>
    <el-dialog v-model="dialogVisible" title="转存详情 · 原路径 → 整理后路径" width="min(860px, 94vw)" append-to-body>
      <div class="dialog-head">
        <span class="ph-muted">共 {{ details.length }} 个文件，按季集排序</span>
        <span v-if="aiCount" class="ai-badge">AI 识别 {{ aiCount }}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>识别为</th>
              <th>原网盘路径</th>
              <th>整理后路径</th>
              <th>大小</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(d, i) in visible" :key="d.fid || i" :class="{ failed: d.status === 'failed', skipped: d.status === 'skipped-existing' }">
              <td>
                <span v-if="d.seasonNumber != null" class="ep-code">S{{ String(d.seasonNumber).padStart(2, '0') }}E{{ String(d.episodeNumber).padStart(2, '0') }}</span>
                <span v-else class="ph-muted">—</span>
                <span v-if="d.source === 'ai'" class="ai-tag">AI</span>
                <span v-if="d.status === 'failed'" class="fail-tag">移动失败</span>
                <span v-if="d.status === 'skipped-existing'" class="skip-tag">同名跳过</span>
              </td>
              <td class="path" :title="d.originalPath">{{ shortPath(d.originalPath) }}</td>
              <td class="path" :title="d.finalPath">{{ shortPath(d.finalPath) }}</td>
              <td class="size">{{ d.sizeBytes ? formatBytes(d.sizeBytes) : '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <button v-if="details.length > MAX" class="more-btn" @click="showAll = !showAll">
        {{ showAll ? '收起' : `显示全部 ${details.length} 个` }}
      </button>
    </el-dialog>
  </div>
</template>

<style scoped>
.transfer-detail { margin-top: 10px; }
.dialog-head { display: flex; align-items: center; gap: 8px; font-size: 12.5px; margin-bottom: 8px; }
.ai-badge { background: var(--color-info, #E6F1FB); color: var(--color-text-info, #185FA5); padding: 1px 6px; border-radius: 4px; font-size: 11px; }
.table-wrap { max-height: 60vh; overflow: auto; border: 1px solid var(--color-border-tertiary); border-radius: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--color-border-tertiary); vertical-align: top; }
th { position: sticky; top: 0; background: var(--color-background-secondary); font-weight: 500; white-space: nowrap; }
tr.failed { opacity: 0.6; }
tr.skipped { opacity: 0.65; }
.skip-tag { margin-left: 4px; font-size: 10px; padding: 0 4px; border-radius: 3px; background: var(--color-warning, #FAEEDA); color: var(--color-text-warning, #854F0B); }
.path { max-width: 300px; word-break: break-all; color: var(--color-text-secondary); }
.size { white-space: nowrap; color: var(--color-text-tertiary); }
.ep-code { font-family: var(--font-mono); }
.ai-tag, .fail-tag { margin-left: 4px; font-size: 10px; padding: 0 4px; border-radius: 3px; }
.ai-tag { background: var(--color-info, #E6F1FB); color: var(--color-text-info, #185FA5); }
.fail-tag { background: var(--color-danger, #FCEBEB); color: var(--color-text-danger, #A32D2D); }
.more-btn { margin-top: 6px; font-size: 12px; background: none; border: none; color: var(--color-text-info, #185FA5); cursor: pointer; padding: 0; }
</style>
