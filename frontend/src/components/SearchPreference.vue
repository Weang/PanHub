<script setup>
import { computed } from 'vue';
import { QUALITY_OPTIONS, preferenceHint } from '../utils/preference.js';

const props = defineProps({
  modelValue: { type: Object, default: () => ({}) },
  // 设置页直接绑定 draft（设置项的 key 带 preference. 前缀）
  keyPrefix: { type: String, default: '' },
  // 仅在设置页展示：TC / 枪版属于影院偷拍版本，是硬过滤开关
  showBlockCam: { type: Boolean, default: false },
});

const value = computed(() => props.modelValue || {});
const flag = (key) => Boolean(value.value[`${props.keyPrefix}${key}`]);
const hints = computed(() => preferenceHint({
  resolution1080p: flag('resolution1080p'),
  resolution4k: flag('resolution4k'),
  dolbyVision: flag('dolbyVision'),
  hdr: flag('hdr'),
  highFps: flag('highFps'),
  highBitrate: flag('highBitrate'),
  blockCamVersion: flag('blockCamVersion'),
}));
// 宿主传的是 reactive 对象：直接 mutate 其属性即可响应式生效。
const set = (key, val) => {
  if (props.modelValue && typeof props.modelValue === 'object') props.modelValue[`${props.keyPrefix}${key}`] = val;
};
</script>

<template>
  <div class="search-pref">
    <div class="pref-row wrap">
      <el-checkbox
        v-for="opt in QUALITY_OPTIONS"
        :key="opt.key"
        :model-value="flag(opt.key)"
        @update:model-value="set(opt.key, $event)"
      >{{ opt.label }}</el-checkbox>
    </div>
    <div v-if="showBlockCam" class="block-row">
      <el-checkbox
        :model-value="flag('blockCamVersion')"
        @update:model-value="set('blockCamVersion', $event)"
      >屏蔽 TC / 枪版</el-checkbox>
      <span class="block-hint">搜索资源时过滤 TC、TS、CAM、枪版等影院偷拍版本</span>
    </div>
    <div class="pref-hints">
      <div v-for="(line, index) in hints" :key="index">{{ line }}</div>
    </div>
  </div>
</template>

<style scoped>
.search-pref { display: flex; flex-direction: column; gap: 10px; }
.pref-row { display: flex; align-items: center; gap: 14px; font-size: 15px; }
.pref-row.wrap { flex-wrap: wrap; }
.block-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; font-size: 15px; }
.block-hint { color: var(--ph-text-3); font-size: 13.5px; }
.pref-hints {
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-border);
  font-size: 14px;
  line-height: 1.7;
  color: var(--ph-text-2);
}
</style>
