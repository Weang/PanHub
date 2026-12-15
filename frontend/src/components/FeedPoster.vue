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
      <span v-if="item.source === 'douban'" class="feed-source douban">豆瓣</span>
      <span v-else-if="item.local" class="feed-source local">已入库</span>
      <span v-else class="feed-source tmdb">TMDB</span>
      <div class="feed-caption">
        <div class="feed-title" :title="item.title">{{ item.title }}</div>
        <div class="feed-sub">{{ item.year || (item.type === 'series' ? '剧集' : '电影') }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
defineProps({
  item: { type: Object, required: true },
});
</script>

<style scoped>
.feed-poster { width: 100%; }
.feed-cover {
  position: relative;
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
  font-size: 15px;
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
  font-size: 11px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
}
.feed-source {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 1;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  color: #fff;
  background: rgba(10, 14, 22, 0.72);
}
.feed-source.douban { background: #2ea44f; }
.feed-source.local { background: var(--ph-accent); }
.feed-caption {
  position: absolute;
  inset: auto 0 0 0;
  padding: 22px 8px 8px;
  background: linear-gradient(180deg, transparent, rgba(6, 9, 14, 0.88));
  color: #fff;
}
.feed-title {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.feed-sub {
  margin-top: 2px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
