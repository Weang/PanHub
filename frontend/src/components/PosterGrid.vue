<template>
  <div>
    <div v-if="loading" class="poster-grid">
      <div v-for="n in skeleton" :key="n" class="ph-card" style="overflow: hidden">
        <el-skeleton animated>
          <template #template>
            <el-skeleton-item variant="image" style="width: 100%; aspect-ratio: 2 / 3" />
            <div style="padding: 10px">
              <el-skeleton-item variant="text" style="width: 80%" />
              <el-skeleton-item variant="text" style="width: 50%; margin-top: 6px" />
            </div>
          </template>
        </el-skeleton>
      </div>
    </div>
    <div v-else-if="items.length" class="poster-grid">
      <MediaPoster v-for="item in items" :key="item.id" :item="item" @click="$emit('select', item)" />
    </div>
    <slot v-else name="empty">
      <EmptyState title="还没有影视数据" description="添加媒体服务器并执行一次同步后，这里会显示真实的媒体库内容。" />
    </slot>
  </div>
</template>

<script setup>
import MediaPoster from './MediaPoster.vue';
import EmptyState from './EmptyState.vue';

defineProps({
  items: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  skeleton: { type: Number, default: 12 },
});
defineEmits(['select']);
</script>
