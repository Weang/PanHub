<template>
  <div class="ph-card stat-card">
    <div class="stat-label">
      <el-icon v-if="icon" :style="{ color: toneColor }"><component :is="icon" /></el-icon>
      <span>{{ label }}</span>
    </div>
    <div class="stat-value">
      <template v-if="loading"><span class="ph-muted">—</span></template>
      <template v-else>{{ displayValue }}<small v-if="suffix">{{ suffix }}</small></template>
    </div>
    <div class="stat-foot">
      <slot name="foot">{{ foot }}</slot>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  label: { type: String, required: true },
  value: { type: [Number, String], default: 0 },
  suffix: { type: String, default: '' },
  foot: { type: String, default: '' },
  icon: { type: [Object, Function], default: null },
  tone: { type: String, default: 'accent' },
  loading: { type: Boolean, default: false },
  format: { type: Boolean, default: false },
});

const toneColor = computed(() => {
  const map = {
    accent: 'var(--ph-accent)',
    success: 'var(--ph-success)',
    warn: 'var(--ph-warn)',
    danger: 'var(--ph-danger)',
    muted: 'var(--ph-text-3)',
  };
  return map[props.tone] || map.accent;
});

const displayValue = computed(() => {
  const value = props.value;
  if (value === null || value === undefined) return '—';
  if (props.format && typeof value === 'number') return value.toLocaleString('zh-CN');
  return value;
});
</script>
