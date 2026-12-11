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
      <div class="poster-caption">
        <div class="poster-title" :title="item.title">{{ item.title }}</div>
        <div class="poster-sub">
          <span>{{ item.year || '年份未知' }}</span>
          <span v-if="item.type === 'series'">· {{ item.seasonCount || 0 }} 季 {{ item.episodeCount || 0 }} 集</span>
          <span v-else-if="item.fileCount">· {{ item.fileCount }} 个文件</span>
        </div>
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

<style scoped>
.poster-card {
  cursor: pointer;
  border-radius: var(--ph-radius-sm);
  overflow: hidden;
  background: var(--ph-panel);
  border: 1px solid var(--ph-border);
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
}
.poster-card:hover {
  transform: translateY(-3px);
  box-shadow: var(--ph-shadow);
  border-color: var(--ph-border-strong);
}
.poster-frame {
  position: relative;
  aspect-ratio: 2 / 3;
  background: linear-gradient(135deg, var(--ph-panel-3), var(--ph-panel-2));
  overflow: hidden;
}
.poster-frame img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.poster-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 14px;
  text-align: center;
  font-size: 15px;
  font-weight: 650;
  color: var(--ph-text-2);
  background: linear-gradient(150deg, var(--ph-panel-3), var(--ph-panel-2));
  line-height: 1.35;
}
.poster-badge {
  position: absolute;
  left: 8px;
  top: 8px;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  background: rgba(10, 14, 22, 0.72);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  backdrop-filter: blur(4px);
  z-index: 1;
}
.poster-badge.right {
  left: auto;
  right: 8px;
}
.poster-badge.missing {
  top: auto;
  bottom: auto;
  bottom: 58px;
  background: rgba(190, 42, 42, 0.9);
}
.poster-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 34px 10px 10px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.86));
  color: #fff;
}
.poster-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #fff;
}
.poster-sub {
  margin-top: 2px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.82);
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  overflow: hidden;
}
</style>
