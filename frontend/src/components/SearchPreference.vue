<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: { type: Object, default: () => ({}) },
});
const emit = defineEmits(['update:modelValue']);

// 6 个画质勾选项，直接对应后端 qualityPreference.js 的识别项
const OPTIONS = [
  { key: 'resolution1080p', label: '1080p' },
  { key: 'resolution4k', label: '4K' },
  { key: 'dolbyVision', label: '杜比视界' },
  { key: 'hdr', label: 'HDR' },
  { key: 'highFps', label: '高帧率' },
  { key: 'highBitrate', label: '高码率' },
];

const value = computed(() => props.modelValue || {});
const set = (key, val) => emit('update:modelValue', { ...value.value, [key]: val });
</script>

<template>
  <div class="search-pref">
    <div class="pref-row wrap">
      <el-checkbox
        v-for="opt in OPTIONS"
        :key="opt.key"
        :model-value="Boolean(value[opt.key])"
        @update:model-value="set(opt.key, $event)"
      >{{ opt.label }}</el-checkbox>
    </div>
  </div>
</template>

<style scoped>
.search-pref { display: flex; flex-direction: column; gap: 8px; }
.pref-row { display: flex; align-items: center; gap: 14px; font-size: 13px; }
.pref-row.wrap { flex-wrap: wrap; }
</style>
