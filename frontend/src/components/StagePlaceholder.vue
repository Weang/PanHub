<template>
  <div class="ph-card pad">
    <div class="ph-row" style="align-items: flex-start; gap: 14px">
      <div class="stage-icon">
        <el-icon :size="20"><component :is="icon" /></el-icon>
      </div>
      <div style="flex: 1; min-width: 0">
        <div class="ph-row" style="gap: 8px">
          <strong style="font-size: 15px">{{ title }}</strong>
          <span class="ph-chip warn">{{ stage }}</span>
        </div>
        <p class="ph-muted" style="margin: 8px 0 0; font-size: 13px; line-height: 1.7">{{ description }}</p>

        <div v-if="planned && planned.length" class="planned">
          <div class="planned-title">该页面在实现后会提供</div>
          <ul>
            <li v-for="item in planned" :key="item">{{ item }}</li>
          </ul>
        </div>

        <div v-if="blockedBy" class="blocked">
          <el-icon><InfoFilled /></el-icon>
          <span>{{ blockedBy }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { InfoFilled, Box } from '@element-plus/icons-vue';

defineProps({
  title: { type: String, required: true },
  stage: { type: String, default: 'P2' },
  description: { type: String, default: '' },
  planned: { type: Array, default: () => [] },
  blockedBy: { type: String, default: '' },
  icon: { type: [Object, Function], default: Box },
});
</script>

<style scoped>
.stage-icon {
  width: 42px;
  height: 42px;
  border-radius: 11px;
  display: grid;
  place-items: center;
  background: var(--ph-accent-soft);
  color: var(--ph-accent);
  flex: none;
}
.planned {
  margin-top: 16px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-border);
}
.planned-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ph-text-2);
  margin-bottom: 6px;
}
.planned ul {
  margin: 0;
  padding-left: 18px;
  color: var(--ph-text-2);
  font-size: 12.5px;
  line-height: 1.9;
}
.blocked {
  margin-top: 14px;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 12.5px;
  color: var(--ph-warn);
  background: var(--ph-warn-soft);
  padding: 10px 12px;
  border-radius: 9px;
  line-height: 1.6;
}
</style>
