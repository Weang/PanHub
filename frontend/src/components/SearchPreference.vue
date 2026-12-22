<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: { type: Object, default: () => ({}) },
  // 仅电影入库弹窗展示：TC / 枪版属于影院偷拍版本，是硬过滤开关
  showBlockCam: { type: Boolean, default: false },
});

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
const maxSizeGb = computed(() => {
  const parsed = Number(value.value.maxSizeGb);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
});
// 宿主传的是 const reactive 对象：直接 mutate 其属性即可响应式生效。
// 不能 emit 新对象让 v-model 整体替换——setup 内的 const 绑定无法被重新赋值，勾选会反弹。
const set = (key, val) => {
  if (props.modelValue && typeof props.modelValue === 'object') props.modelValue[key] = val;
};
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
    <div v-if="showBlockCam" class="block-row">
      <el-checkbox
        :model-value="Boolean(value.blockCamVersion)"
        @update:model-value="set('blockCamVersion', $event)"
      >屏蔽 TC / 枪版</el-checkbox>
      <span class="block-hint">搜索资源时过滤 TC、TS、CAM、枪版等影院偷拍版本</span>
    </div>
    <div class="size-row">
      <span class="size-label">最大文件大小</span>
      <el-input-number
        :model-value="maxSizeGb"
        :min="0"
        :max="10000"
        :step="1"
        controls-position="right"
        style="width: 140px"
        @update:model-value="set('maxSizeGb', Math.max(0, Math.round(Number($event) || 0)))"
      />
      <span class="size-unit">GB</span>
      <span class="block-hint">0 表示不限制；如填 15 表示只选用不超过 15GB 的资源</span>
    </div>
  </div>
</template>

<style scoped>
.search-pref { display: flex; flex-direction: column; gap: 8px; }
.pref-row { display: flex; align-items: center; gap: 14px; font-size: 15px; }
.pref-row.wrap { flex-wrap: wrap; }
.block-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; font-size: 15px; }
.block-hint { color: var(--ph-text-3); font-size: 13.5px; }
.size-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; font-size: 15px; }
.size-label { color: var(--ph-text-2); }
.size-unit { color: var(--ph-text-3); font-size: 14px; margin-left: -4px; }
</style>
