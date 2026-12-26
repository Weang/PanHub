<template>
  <div class="poster-card" @click="$emit('click', item)">
    <div class="poster-frame">
      <img v-if="item.posterUrl && !failed" :src="item.posterUrl" :alt="item.title" loading="lazy" @error="failed = true" />
      <div v-else class="poster-fallback">{{ initials }}</div>
      <span class="poster-badge">{{ item.type === 'movie' ? '电影' : '剧集' }}</span>
      <span v-if="item.serverCount > 1 && !item.displayStatus" class="poster-badge right">{{ item.serverCount }} 台</span>
      <!-- 入库/下载状态：下载中 / 已转存待媒体库刷新，直接体现在海报上 -->
      <span v-if="item.displayStatus === 'downloading'" class="poster-badge status downloading">下载中</span>
      <span v-else-if="item.displayStatus === 'ingest_pending'" class="poster-badge status pending">已转存待刷新</span>
      <span v-if="item.type === 'series' && item.pendingEpisodeCount" class="poster-badge pending-count">
        待刷新 {{ item.pendingEpisodeCount }} 集
      </span>
      <span v-if="item.type === 'series' && item.missingEpisodeCount" class="poster-badge missing">
        缺 {{ item.missingEpisodeCount }} 集
      </span>
      <!-- hover 浮层：类型 + 简介（与在线影视 FeedPoster 一致），可附带 hover 操作按钮 -->
      <div v-if="hoverInfo || $slots.actions" class="poster-hover">
        <div v-if="item.genres?.length" class="poster-hover-genres">
          <span v-for="g in item.genres" :key="g" class="poster-hover-genre">{{ g }}</span>
        </div>
        <div v-if="hoverInfo" class="poster-hover-overview">{{ item.overview || '暂无简介' }}</div>
        <div v-if="$slots.actions" class="poster-hover-actions" @click.stop>
          <slot name="actions" />
        </div>
      </div>
      <div class="poster-caption">
        <div class="poster-title" :title="item.title">{{ item.title }}</div>
        <div v-if="!hideSub" class="poster-sub">
          <span>{{ item.year || '年份未知' }}</span>
          <span v-if="item.type === 'series' && !hideSeasonInfo">· {{ item.seasonCount || 0 }} 季 {{ item.episodeCount || 0 }} 集</span>
          <span v-else-if="item.fileCount && !hideSeasonInfo">· {{ item.fileCount }} 个文件</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({
  item: { type: Object, required: true },
  // 隐藏「X 季 Y 集 / N 个文件」副信息，只保留标题与年份/上映时间（预定影视等场景）
  hideSeasonInfo: { type: Boolean, default: false },
  // 隐藏整行副信息（年份与季集），只保留标题（自动追更卡片等场景）
  hideSub: { type: Boolean, default: false },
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

// 有简介或类型才显示 hover 浮层，避免无内容的空白遮罩
const hoverInfo = computed(() => Boolean(props.item.overview) || Boolean(props.item.genres?.length));
</script>

<style scoped>
.poster-card {
  cursor: pointer;
  border-radius: var(--ph-radius-sm);
  overflow: hidden;
  background: var(--ph-panel);
  border: 1px solid var(--ph-border);
  transition: box-shadow 0.18s ease, border-color 0.18s ease;
}
.poster-card:hover {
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
  font-size: 17px;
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
  font-size: 14px;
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
.poster-badge.status {
  left: auto;
  right: 8px;
  top: 34px;
}
.poster-badge.status.downloading { background: rgba(26, 120, 200, 0.92); }
.poster-badge.status.pending { background: rgba(150, 110, 20, 0.92); }
.poster-badge.pending-count {
  left: auto;
  right: 8px;
  bottom: 8px;
  background: rgba(150, 110, 20, 0.92);
}
/* hover 浮层：类型 + 简介 */
.poster-hover {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 6px;
  padding: 10px;
  color: #fff;
  background: linear-gradient(180deg, rgba(8, 11, 18, 0.35) 0%, rgba(8, 11, 18, 0.94) 100%);
  opacity: 0;
  transition: opacity 0.2s ease;
  pointer-events: none;
}
.poster-card:hover .poster-hover { opacity: 1; }
.poster-hover-genres { display: flex; flex-wrap: wrap; gap: 5px; }
.poster-hover-genre {
  font-size: 12.5px;
  padding: 1px 7px;
  border-radius: 10px;
  background: var(--ph-accent, #5b8def);
  color: #fff;
}
.poster-hover-overview {
  font-size: 13.5px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
}
.poster-hover-actions {
  display: flex;
  gap: 6px;
  margin-top: 4px;
  pointer-events: auto;
  transform: translateY(4px);
  transition: transform 0.2s ease;
}
.poster-card:hover .poster-hover-actions {
  transform: none;
}
.poster-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 34px 10px 10px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.86));
  color: #fff;
  transition: opacity 0.2s ease;
}
.poster-card:hover .poster-caption { opacity: 0; }
.poster-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #fff;
}
.poster-sub {
  margin-top: 2px;
  font-size: 14px;
  color: rgba(255, 255, 255, 0.82);
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  overflow: hidden;
}
</style>
