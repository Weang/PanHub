<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="min(720px, 94vw)"
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
    @open="onOpen"
  >
    <div class="fb-toolbar">
      <div class="fb-crumbs">
        <button type="button" class="fb-crumb" :class="{ active: stack.length === 0 }" @click="goRoot">
          <el-icon><HomeFilled /></el-icon>
          根目录
        </button>
        <template v-for="(crumb, index) in stack" :key="crumb.fid">
          <span class="fb-sep">/</span>
          <button type="button" class="fb-crumb" :class="{ active: index === stack.length - 1 }" @click="goDepth(index)">
            {{ crumb.name }}
          </button>
        </template>
      </div>
      <el-button size="small" :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
    </div>

    <div v-if="loading && !items.length" class="ph-muted fb-state">读取文件列表…</div>
    <div v-else-if="loadError" class="fb-state">
      <EmptyState title="无法读取文件" :description="loadError" :icon="WarningFilled" />
    </div>
    <div v-else-if="!items.length" class="fb-state">
      <EmptyState title="这个文件夹是空的" description="换一个目录看看，或点右上角刷新。" />
    </div>
    <div v-else class="fb-list">
      <div
        v-for="item in sortedItems"
        :key="item.fid"
        class="fb-row"
        :class="{ dir: item.isDir }"
        @click="onItemClick(item)"
      >
        <el-icon class="fb-icon"><component :is="item.isDir ? Folder : Document" /></el-icon>
        <span class="fb-name" :title="item.name">{{ item.name }}</span>
        <span class="fb-size">{{ item.isDir ? '文件夹' : formatBytes(item.size) }}</span>
        <span class="fb-time">{{ item.updatedAt ? item.updatedAt.slice(0, 16).replace('T', ' ') : '' }}</span>
        <el-icon v-if="item.isDir" class="fb-arrow"><ArrowRight /></el-icon>
      </div>
    </div>

    <div v-if="total > pageSize" class="fb-pager">
      <el-button size="small" :disabled="page <= 1 || loading" @click="changePage(page - 1)">上一页</el-button>
      <span class="ph-muted">第 {{ page }} / {{ Math.ceil(total / pageSize) }} 页 · 共 {{ total }} 项</span>
      <el-button size="small" :disabled="page >= Math.ceil(total / pageSize) || loading" @click="changePage(page + 1)">下一页</el-button>
    </div>

    <template #footer>
      <span class="ph-muted" style="font-size: 12px">仅浏览，不会修改网盘文件</span>
      <el-button @click="$emit('update:modelValue', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import {
  ArrowRight, Document, Folder, HomeFilled, Refresh, WarningFilled,
} from '@element-plus/icons-vue';
import EmptyState from './EmptyState.vue';
import { api } from '../api/index.js';
import { formatBytes } from '../utils/format.js';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  accountId: { type: [Number, String], default: null },
  accountName: { type: String, default: '' },
  providerLabel: { type: String, default: '' },
});
defineEmits(['update:modelValue']);

const title = computed(() => `文件浏览 · ${props.accountName || props.providerLabel || '网盘'}`);
const loading = ref(false);
const loadError = ref('');
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 200;
// 路径栈：[{ fid, name }]，根目录为空
const stack = ref([]);

const sortedItems = computed(() => {
  // 目录在前，文件在后；同类按名称排
  return [...items.value].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
});

const currentFid = computed(() => (stack.value.length ? stack.value[stack.value.length - 1].fid : '0'));

watch(() => props.modelValue, (open) => {
  if (open) onOpen();
});

function onOpen() {
  stack.value = [];
  page.value = 1;
  load();
}

async function load() {
  if (!props.accountId) {
    loadError.value = '未指定网盘账号';
    return;
  }
  loading.value = true;
  loadError.value = '';
  try {
    const result = await api.cloud.browseFiles({
      accountId: props.accountId,
      pdirFid: currentFid.value,
      page: page.value,
      pageSize,
    });
    items.value = result.items || [];
    total.value = result.total || 0;
  } catch (error) {
    loadError.value = error.message;
    items.value = [];
    total.value = 0;
  } finally {
    loading.value = false;
  }
}

function onItemClick(item) {
  if (!item.isDir) return;
  stack.value = [...stack.value, { fid: item.fid, name: item.name }];
  page.value = 1;
  load();
}

function goRoot() {
  if (!stack.value.length) return;
  stack.value = [];
  page.value = 1;
  load();
}

function goDepth(index) {
  stack.value = stack.value.slice(0, index + 1);
  page.value = 1;
  load();
}

function changePage(next) {
  page.value = next;
  load();
}
</script>

<style scoped>
.fb-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.fb-crumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.fb-crumb {
  border: none;
  background: none;
  cursor: pointer;
  color: var(--ph-text-3);
  font-size: 12.5px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 3px;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fb-crumb:hover { color: var(--ph-accent); }
.fb-crumb.active { color: var(--ph-text-1); font-weight: 600; }
.fb-sep { color: var(--ph-text-3); }
.fb-state { padding: 28px 0; }
.fb-list { border: 1px solid var(--ph-border); border-radius: 8px; overflow: hidden; }
.fb-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--ph-border);
  font-size: 12.5px;
}
.fb-row:last-child { border-bottom: none; }
.fb-row.dir { cursor: pointer; }
.fb-row.dir:hover { background: var(--ph-hover, rgba(0, 0, 0, 0.03)); }
.fb-icon { color: var(--ph-text-3); font-size: 16px; }
.fb-row.dir .fb-icon { color: var(--ph-accent); }
.fb-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fb-size { width: 90px; text-align: right; color: var(--ph-text-3); }
.fb-time { width: 130px; text-align: right; color: var(--ph-text-3); font-size: 11.5px; }
.fb-arrow { color: var(--ph-text-3); }
.fb-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 12px;
}
</style>
