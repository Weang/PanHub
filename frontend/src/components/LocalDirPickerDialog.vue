<template>
  <el-dialog
    :model-value="modelValue"
    title="选择本地文件夹"
    width="min(720px, 94vw)"
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
    @open="onOpen"
  >
    <div class="ld-toolbar">
      <el-input
        v-model="pathInput"
        size="small"
        placeholder="输入 PanHub 运行环境内的绝对路径后回车跳转"
        @keyup.enter="goPath"
      />
      <el-button size="small" :icon="Refresh" :loading="loading" @click="load()">刷新</el-button>
    </div>

    <div class="ld-crumbs">
      <button type="button" class="ld-crumb" :class="{ active: currentPath === '/' }" @click="goPathTo('/')">
        <el-icon><HomeFilled /></el-icon>
        根目录
      </button>
      <template v-for="crumb in crumbs" :key="crumb.path">
        <span class="ld-sep">/</span>
        <button type="button" class="ld-crumb" :class="{ active: crumb.path === currentPath }" @click="goPathTo(crumb.path)">
          {{ crumb.name }}
        </button>
      </template>
      <el-button v-if="parent && parent !== currentPath" size="small" link class="ld-up" @click="goPathTo(parent)">上一级</el-button>
    </div>

    <div v-if="loading && !dirs.length" class="ph-muted ld-state">读取目录…</div>
    <div v-else-if="error" class="ld-state">
      <EmptyState title="无法读取目录" :description="error" :icon="WarningFilled" />
    </div>
    <div v-else-if="!dirs.length" class="ph-muted ld-state">
      当前文件夹没有子目录。可以直接选择当前目录，或在上方输入其它路径。
    </div>
    <div v-else class="ld-list">
      <div v-for="item in dirs" :key="item.path" class="ld-row" @click="goPathTo(item.path)">
        <el-icon class="ld-icon"><Folder /></el-icon>
        <span class="ld-name" :title="item.path">{{ item.name }}</span>
        <el-icon class="ld-arrow"><ArrowRight /></el-icon>
      </div>
    </div>

    <template #footer>
      <span class="ld-current" :title="currentPath">当前目录：{{ currentPath }}</span>
      <el-button @click="$emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :disabled="Boolean(error)" @click="confirm">选择此文件夹</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { ArrowRight, Folder, HomeFilled, Refresh, WarningFilled } from '@element-plus/icons-vue';
import EmptyState from './EmptyState.vue';
import { api } from '../api/index.js';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  initialPath: { type: String, default: '' },
});
const emit = defineEmits(['update:modelValue', 'select']);

const currentPath = ref('/');
const pathInput = ref('');
const dirs = ref([]);
const parent = ref(null);
const loading = ref(false);
const error = ref('');

const crumbs = computed(() => {
  const parts = currentPath.value.split('/').filter(Boolean);
  return parts.map((name, index) => ({ name, path: `/${parts.slice(0, index + 1).join('/')}` }));
});

watch(() => props.modelValue, (open) => {
  if (open) onOpen();
});

function onOpen() {
  const initial = String(props.initialPath || '').trim();
  currentPath.value = initial.startsWith('/') ? initial : '/';
  load(currentPath.value);
}

async function load(target = currentPath.value) {
  loading.value = true;
  error.value = '';
  try {
    const result = await api.localDirs({ path: target });
    currentPath.value = result.path;
    pathInput.value = result.path;
    dirs.value = result.dirs || [];
    parent.value = result.parent || null;
  } catch (err) {
    error.value = err?.message || '读取目录失败';
    dirs.value = [];
  } finally {
    loading.value = false;
  }
}

function goPathTo(target) {
  if (target !== currentPath.value) load(target);
}

function goPath() {
  load(pathInput.value);
}

function confirm() {
  emit('select', currentPath.value);
  emit('update:modelValue', false);
}
</script>

<style scoped>
.ld-toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.ld-crumbs { display: flex; align-items: center; flex-wrap: wrap; gap: 2px; margin-bottom: 10px; min-width: 0; }
.ld-crumb {
  border: none; background: none; cursor: pointer; color: var(--ph-text-3);
  font-size: 14.5px; display: inline-flex; align-items: center; gap: 3px;
  padding: 2px 3px; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ld-crumb:hover { color: var(--ph-accent); }
.ld-crumb.active { color: var(--ph-text-1); font-weight: 600; }
.ld-sep { color: var(--ph-text-3); }
.ld-up { margin-left: 8px; }
.ld-state { padding: 28px 0; text-align: center; font-size: 14.5px; }
.ld-list { border: 1px solid var(--ph-border); border-radius: 8px; overflow: hidden; max-height: 340px; overflow-y: auto; }
.ld-row {
  display: flex; align-items: center; gap: 10px; padding: 9px 12px;
  border-bottom: 1px solid var(--ph-border); font-size: 14.5px; cursor: pointer;
}
.ld-row:last-child { border-bottom: none; }
.ld-row:hover { background: var(--ph-hover, rgba(0, 0, 0, 0.03)); }
.ld-icon { color: var(--ph-accent); font-size: 18px; }
.ld-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ld-arrow { color: var(--ph-text-3); }
.ld-current {
  margin-right: auto; color: var(--ph-text-3); font-size: 14px;
  max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>
