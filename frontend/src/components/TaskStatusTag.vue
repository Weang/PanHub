<template>
  <span class="ph-chip" :class="tone">
    <span v-if="active" class="ph-dot" :class="dotClass" style="width: 6px; height: 6px" />
    {{ label }}
  </span>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  status: { type: String, default: 'pending' },
});

const MAP = {
  pending: { label: '等待中', tone: '', active: false, dot: '' },
  running: { label: '执行中', tone: 'accent', active: true, dot: 'online' },
  searching: { label: '搜索中', tone: 'accent', active: true, dot: 'online' },
  filtering: { label: '筛选中', tone: 'accent', active: true, dot: 'online' },
  transferring: { label: '转存中', tone: 'accent', active: true, dot: 'online' },
  organizing: { label: '整理中', tone: 'accent', active: true, dot: 'online' },
  syncing: { label: '同步中', tone: 'accent', active: true, dot: 'online' },
  completed: { label: '已完成', tone: 'success', active: false, dot: '' },
  failed: { label: '失败', tone: 'danger', active: false, dot: '' },
  cancelled: { label: '已取消', tone: '', active: false, dot: '' },
};

const config = computed(() => MAP[props.status] || { label: props.status, tone: '', active: false, dot: '' });
const label = computed(() => config.value.label);
const tone = computed(() => config.value.tone);
const active = computed(() => config.value.active);
const dotClass = computed(() => config.value.dot);
</script>
