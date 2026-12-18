<template>
  <div class="feed-poster">
    <div class="feed-cover">
      <div class="feed-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
      <img
        v-if="item.posterUrl"
        :src="item.posterUrl"
        :alt="item.title"
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="$event.target.style.display = 'none'"
      />
      <span v-if="item.rating" class="feed-rating">{{ item.rating.toFixed(1) }}</span>
      <span v-if="item.local" class="feed-source local">已入库</span>
      <!-- hover 浮层：类型 + 简介 -->
      <div v-if="hoverInfo" class="feed-hover">
        <div v-if="item.genres?.length" class="feed-hover-genres">
          <span v-for="g in item.genres" :key="g" class="feed-hover-genre">{{ g }}</span>
        </div>
        <div class="feed-hover-overview">{{ item.overview || '暂无简介' }}</div>
      </div>
      <div class="feed-caption">
        <div class="feed-title" :title="item.title">{{ item.title }}</div>
        <div class="feed-sub">{{ item.year || (item.type === 'series' ? '剧集' : '电影') }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  item: { type: Object, required: true },
});

// 有简介或类型才显示 hover 浮层，避免无内容的空白遮罩
const hoverInfo = computed(() => Boolean(props.item.overview) || Boolean(props.item.genres?.length));
</script>

<style scoped>
.feed-poster { width: 100%; }
.feed-cover {
  position: relative;
  cursor: pointer;
  aspect-ratio: 2 / 3;
  border-radius: 8px;
  overflow: hidden;
  background: linear-gradient(135deg, var(--ph-panel-3, #2a2d35), var(--ph-panel-2, #1f2229));
}
.feed-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 17px;
  font-weight: 650;
  color: var(--ph-text-3);
}
.feed-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.feed-rating {
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 1;
  background: #f5c518;
  color: #1a1a1a;
  font-size: 16px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 5px;
}
.feed-source {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 1;
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  color: #fff;
  background: rgba(10, 14, 22, 0.72);
}
.feed-source.local { background: var(--ph-accent); }
/* hover 浮层：类型 + 简介 */
.feed-hover {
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
.feed-cover:hover .feed-hover { opacity: 1; }
.feed-hover-genres { display: flex; flex-wrap: wrap; gap: 5px; }
.feed-hover-genre {
  font-size: 12.5px;
  padding: 1px 7px;
  border-radius: 10px;
  background: var(--ph-accent, #5b8def);
  color: #fff;
}
.feed-hover-overview {
  font-size: 13.5px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
}
.feed-cover:hover .feed-caption { opacity: 0; }
.feed-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 26px 9px 9px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.88));
  color: #fff;
  transition: opacity 0.2s ease;
}
.feed-title {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.feed-sub {
  margin-top: 2px;
  font-size: 14.5px;
  color: rgba(255, 255, 255, 0.8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
