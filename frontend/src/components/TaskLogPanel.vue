<script setup>
import { computed } from 'vue';
import { linkifyLog } from '../utils/format.js';

const props = defineProps({
  logs: { type: Array, default: () => [] },
});

function fmtTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function minuteKey(iso) {
  if (!iso) return '未知时间';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知时间';
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 按分钟分组；组内保持原顺序
const groups = computed(() => {
  const map = new Map();
  for (const log of props.logs || []) {
    const key = minuteKey(log.created_at);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(log);
  }
  return [...map.entries()].map(([time, items]) => ({ time, items }));
});
</script>

<template>
  <div class="log-panel">
    <div class="log-scroll">
      <div class="log-sticky-title">
        <strong style="font-size: 13px">执行日志</strong>
        <span class="ph-muted" style="font-size: 12px; margin-left: 10px">实时更新 · 共 {{ logs.length }} 条</span>
      </div>
      <div v-if="!logs.length" class="ph-muted" style="padding: 16px 4px; font-size: 12.5px">暂无日志</div>
      <template v-for="group in groups" :key="group.time">
        <div class="time-sticky">{{ group.time }}</div>
        <div v-for="log in group.items" :key="log.id" class="log-line" :class="log.level">
          <span class="log-time">{{ fmtTime(log.created_at) }}</span>
          <span class="log-msg" v-html="linkifyLog(log.message)"></span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.log-scroll {
  max-height: 55vh;
  overflow-y: auto;
  font-family: var(--ph-mono);
  font-size: 12.5px;
  line-height: 1.7;
  padding-right: 6px;
  background: var(--ph-panel-2, var(--color-background-secondary));
  border: 1px solid var(--ph-border, var(--color-border-tertiary));
  border-radius: 9px;
  padding: 4px 12px 10px;
}
.log-sticky-title {
  position: sticky; top: 0; z-index: 3;
  background: var(--ph-panel-2, var(--color-background-secondary));
  padding: 8px 0 10px;
  border-bottom: 1px solid var(--ph-border, var(--color-border-tertiary));
}
.time-sticky {
  position: sticky; top: 38px; z-index: 2;
  background: var(--ph-panel-2, var(--color-background-secondary));
  color: var(--ph-text-3);
  font-size: 12px;
  padding: 5px 0;
  border-bottom: 1px solid var(--ph-border, var(--color-border-tertiary));
}
.log-line { display: flex; gap: 8px; color: var(--ph-text-2); padding: 2px 0; }
.log-line.error { color: var(--ph-danger); }
.log-line.warn { color: var(--ph-warn); }
.log-time { color: var(--ph-text-3); flex: none; }
.log-msg { word-break: break-word; }
</style>
