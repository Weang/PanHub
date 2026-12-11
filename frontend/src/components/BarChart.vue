<template>
  <div class="bar-chart">
    <div v-if="!rows.length" class="ph-muted" style="padding: 18px 0; text-align: center; font-size: 12.5px">
      暂无可统计的数据
    </div>
    <div v-for="row in rows" :key="row.label" class="bar-row">
      <div class="bar-label" :title="row.label">{{ row.label }}</div>
      <div class="bar-track">
        <div class="bar-fill" :style="{ width: `${row.percent}%` }" />
      </div>
      <div class="bar-value">{{ row.value }}</div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  data: { type: Array, default: () => [] },
});

const rows = computed(() => {
  const list = (props.data || []).filter((item) => Number(item.value) > 0);
  const max = Math.max(...list.map((item) => Number(item.value) || 0), 1);
  return list.map((item) => ({
    ...item,
    percent: Math.max(4, Math.round((Number(item.value) / max) * 100)),
  }));
});
</script>

<style scoped>
.bar-chart {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bar-row {
  display: grid;
  grid-template-columns: minmax(72px, 34%) 1fr 44px;
  align-items: center;
  gap: 10px;
}
.bar-label {
  font-size: 12.5px;
  color: var(--ph-text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bar-track {
  height: 8px;
  border-radius: 5px;
  background: var(--ph-panel-3);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 5px;
  background: linear-gradient(90deg, var(--ph-accent), var(--ph-accent-2));
  transition: width 0.4s ease;
}
.bar-value {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--ph-text-2);
  text-align: right;
}
</style>
