<template>
  <div
    class="ph-card stat-card"
    :class="[`tone-${tone}`, { 'stat-clickable': !!to }]"
    @click="handleClick"
  >
    <div class="stat-top">
      <span class="stat-icon" :style="{ color: toneColor, background: toneBg }">
        <el-icon v-if="icon"><component :is="icon" /></el-icon>
      </span>
      <span v-if="$slots.delta" class="stat-delta"><slot name="delta" /></span>
    </div>
    <div class="stat-value">
      <template v-if="loading"><span class="ph-muted">—</span></template>
      <template v-else>{{ displayValue }}<small v-if="suffix">{{ suffix }}</small></template>
    </div>
    <div class="stat-label-row">{{ label }}</div>
    <div class="stat-foot">
      <slot name="foot">{{ foot }}</slot>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();
function handleClick() {
  if (props.to) router.push(props.to);
}

const props = defineProps({
  label: { type: String, required: true },
  value: { type: [Number, String], default: 0 },
  suffix: { type: String, default: '' },
  foot: { type: String, default: '' },
  icon: { type: [Object, Function], default: null },
  tone: { type: String, default: 'accent' },
  loading: { type: Boolean, default: false },
  format: { type: Boolean, default: false },
  /** 传入路由地址后整卡可点击跳转（快捷入口），不传则保持纯展示 */
  to: { type: String, default: '' },
});

const TONES = {
  accent: { color: 'var(--ph-accent)', bg: 'var(--ph-accent-soft)' },
  success: { color: 'var(--ph-success)', bg: 'var(--ph-success-soft)' },
  warn: { color: 'var(--ph-warn)', bg: 'var(--ph-warn-soft)' },
  danger: { color: 'var(--ph-danger)', bg: 'var(--ph-danger-soft)' },
  muted: { color: 'var(--ph-text-3)', bg: 'var(--ph-panel-3)' },
};
const toneColor = computed(() => (TONES[props.tone] || TONES.accent).color);
const toneBg = computed(() => (TONES[props.tone] || TONES.accent).bg);

const displayValue = computed(() => {
  const value = props.value;
  if (value === null || value === undefined) return '—';
  if (props.format && typeof value === 'number') return value.toLocaleString('zh-CN');
  return value;
});
</script>

<style scoped>
.stat-card.stat-clickable {
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease;
}
.stat-card.stat-clickable:hover {
  border-color: var(--ph-accent);
  transform: translateY(-2px);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.1);
}
</style>
