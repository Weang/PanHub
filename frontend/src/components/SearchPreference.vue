<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: { type: Object, default: () => ({}) },
  compact: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue']);

const OPTIONS = [
  { key: 'dolbyVision', label: '杜比视界' },
  { key: 'hdr', label: 'HDR' },
  { key: 'highFps', label: '高帧率' },
  { key: 'highBitrate', label: '高码率' },
];

const value = computed(() => props.modelValue || {});
const set = (key, val) => emit('update:modelValue', { ...value.value, [key]: val });
const setResolution = (val) => {
  const next = { ...value.value, resolution: val };
  if (val) next.enabled = true;
  emit('update:modelValue', next);
};
</script>

<template>
  <div class="search-pref">
    <div class="pref-row">
      <span class="pref-label">选优策略</span>
      <el-radio-group :model-value="value.strategy || 'quality'" @update:model-value="set('strategy', $event)">
        <el-radio-button value="quality">画质优先</el-radio-button>
        <el-radio-button value="space">空间优先</el-radio-button>
      </el-radio-group>
    </div>
    <div class="pref-row">
      <span class="pref-label">优先分辨率</span>
      <el-select
        :model-value="value.resolution || ''"
        placeholder="不限"
        clearable
        style="width: 120px"
        @update:model-value="setResolution"
      >
        <el-option label="4K / 2160p" value="2160p" />
        <el-option label="1080p" value="1080p" />
        <el-option label="720p" value="720p" />
      </el-select>
    </div>
    <div class="pref-row wrap">
      <span class="pref-label">画质偏好</span>
      <el-checkbox
        :model-value="Boolean(value.enabled)"
        @update:model-value="set('enabled', $event)"
      >启用</el-checkbox>
      <el-checkbox
        v-for="opt in OPTIONS"
        :key="opt.key"
        :model-value="Boolean(value[opt.key])"
        :disabled="!value.enabled"
        @update:model-value="set(opt.key, $event)"
      >{{ opt.label }}</el-checkbox>
    </div>
  </div>
</template>

<style scoped>
.search-pref { display: flex; flex-direction: column; gap: 8px; }
.pref-row { display: flex; align-items: center; gap: 10px; font-size: 13px; }
.pref-row.wrap { flex-wrap: wrap; }
.pref-label { color: var(--ph-text-3); width: 72px; flex: none; }
</style>
