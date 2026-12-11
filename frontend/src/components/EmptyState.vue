<template>
  <div class="empty-state">
    <div class="icon">
      <el-icon><component :is="icon" /></el-icon>
    </div>
    <div class="title">{{ title }}</div>
    <div v-if="description" class="desc">{{ description }}</div>
    <div v-if="$slots.actions" class="actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup>
import { Box } from '@element-plus/icons-vue';

defineProps({
  title: { type: String, default: '暂无数据' },
  description: { type: String, default: '' },
  icon: { type: [Object, Function], default: Box },
});
</script>
