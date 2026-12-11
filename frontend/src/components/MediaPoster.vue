<template>
  <div class="poster-card" @click="$emit('click', item)">
    <div class="poster-frame">
      <img v-if="item.posterUrl && !failed" :src="item.posterUrl" :alt="item.title" loading="lazy" @error="failed = true" />
      <div v-else class="poster-fallback">{{ initials }}</div>
      <span class="poster-badge">{{ item.type === 'movie' ? '电影' : '剧集' }}</span>
      <span v-if="item.serverCount > 1" class="poster-badge right">{{ item.serverCount }} 台</span>
      <span v-if="item.type === 'series' && item.missingEpisodeCount" class="poster-badge missing">
        缺 {{ item.missingEpisodeCount }} 集
      </span>
    </div>
    <div class="poster-meta">
      <div class="poster-title" :title="item.title">{{ item.title }}</div>
      <div class="poster-sub">
        <span>{{ item.year || '年份未知' }}</span>
        <span v-if="item.type === 'series'">· {{ item.seasonCount || 0 }} 季 {{ item.episodeCount || 0 }} 集</span>
        <span v-else-if="item.fileCount">· {{ item.fileCount }} 个文件</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({
  item: { type: Object, required: true },
});
defineEmits(['click']);

const failed = ref(false);

watch(
  () => props.item.posterUrl,
  () => {
    failed.value = false;
  },
);

const initials = computed(() => {
  const title = String(props.item.title || '?');
  return title.replace(/\s+/g, '').slice(0, 4);
});
</script>
