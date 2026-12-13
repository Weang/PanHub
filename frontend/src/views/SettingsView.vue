<template>
  <div>
    <PageHeader title="系统设置" description="左侧按分组配置，修改后统一保存；配置会持久化到数据库，容器重建不会丢失。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>重新加载</span>
        </el-button>
        <el-button type="primary" :disabled="!dirtyKeys.length" :loading="saving" @click="save">
          保存修改<template v-if="dirtyKeys.length">（{{ dirtyKeys.length }}）</template>
        </el-button>
      </template>
    </PageHeader>

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="8" animated />
    </div>

    <template v-else>
      <div class="settings-layout">
        <aside class="settings-nav">
          <button
            v-for="nav in navGroups"
            :key="nav.key"
            type="button"
            class="settings-nav-item"
            :class="{ active: activeGroup === nav.key }"
            @click="activeGroup = nav.key"
          >
            <el-icon><component :is="nav.icon" /></el-icon>
            <span class="nav-text">{{ nav.label }}</span>
            <span v-if="dirtyGroups.has(nav.key)" class="nav-dot" />
          </button>
        </aside>

        <div class="settings-content">
          <section v-if="activeGroup === 'backup'" class="ph-card">
            <div class="ph-card-head">
              <span class="ph-card-title"><el-icon><Files /></el-icon>数据与备份</span>
            </div>
            <div class="ph-card-body">
              <div class="kv-list">
                <div><span>数据目录</span><b class="ph-mono">{{ meta?.paths?.dataDir || '—' }}</b></div>
                <div><span>日志目录</span><b class="ph-mono">{{ meta?.paths?.logsDir || '—' }}</b></div>
                <div><span>备份目录</span><b class="ph-mono">{{ meta?.paths?.backupsDir || '—' }}</b></div>
                <div><span>数据库大小</span><b>{{ formatBytes(meta?.paths?.dbSize) }}</b></div>
              </div>
              <div class="hint-box">
                所有数据都在数据目录内：<code>panhub.db</code>（SQLite）、<code>secrets.json</code>（本地加密密钥）、
                <code>logs/</code>。备份时整目录复制即可；迁移到新机器时请一并带上 <code>secrets.json</code>，否则已保存的 API Key 无法解密。
              </div>
            </div>
          </section>

          <section v-else-if="activeGroupObj" class="ph-card">
            <div class="ph-card-head">
              <span class="ph-card-title">
                <el-icon><component :is="activeGroupObj.icon" /></el-icon>
                {{ activeGroupObj.label }}
              </span>
              <div class="ph-row" style="gap: 6px">
                <el-button
                  v-if="activeGroup === 'metadata'"
                  size="small"
                  :loading="tmdbTesting"
                  @click="testTmdb"
                >
                  测试 TMDB
                </el-button>
                <span v-if="activeGroupObj.stage" class="ph-chip warn">{{ activeGroupObj.stage }} 阶段</span>
              </div>
            </div>
            <div class="ph-card-body">
              <p v-if="activeGroupObj.description" class="ph-muted group-description">
                {{ activeGroupObj.description }}
              </p>

              <div v-for="item in activeGroupObj.items" :key="item.key" class="setting-row">
                <div class="setting-label">
                  <div>{{ item.label }}</div>
                  <div v-if="item.description" class="ph-muted">{{ item.description }}</div>
                  <div class="ph-mono" style="font-size: 13px; color: var(--ph-text-3); margin-top: 3px">{{ item.key }}</div>
                </div>

                <div class="setting-control">
                  <el-switch
                    v-if="item.type === 'boolean'"
                    :model-value="Boolean(draft[item.key])"
                    @update:model-value="setValue(item.key, $event)"
                  />
                  <el-input-number
                    v-else-if="item.type === 'number'"
                    :model-value="Number(draft[item.key])"
                    :min="item.min ?? 0"
                    :max="item.max ?? 999999"
                    :step="1"
                    style="width: 150px"
                    @update:model-value="setValue(item.key, $event)"
                  />
                  <el-select
                    v-else-if="item.type === 'select'"
                    :model-value="draft[item.key]"
                    style="width: 150px"
                    @update:model-value="setValue(item.key, $event)"
                  >
                    <el-option v-for="option in item.options" :key="option" :label="option" :value="option" />
                  </el-select>
                  <el-input
                    v-else-if="item.type === 'secret'"
                    :model-value="draft[item.key]"
                    type="password"
                    show-password
                    style="width: 100%"
                    :placeholder="item.configured ? '已配置，留空表示不修改' : '尚未配置'"
                    @update:model-value="setValue(item.key, $event)"
                  />
                  <el-input
                    v-else
                    :model-value="draft[item.key]"
                    style="width: 100%"
                    @update:model-value="setValue(item.key, $event)"
                  />
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Collection,
  Download,
  Files,
  Refresh,
  Setting,
  Star,
  Tickets,
  Timer,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import { api } from '../api/index.js';
import { useAppStore } from '../stores/app.js';
import { formatBytes } from '../utils/format.js';

const app = useAppStore();
const loading = ref(true);
const saving = ref(false);
const settings = ref([]);
const meta = ref(null);
const draft = reactive({});
const initial = reactive({});

const GROUP_META = {
  sync: { label: '同步设置', icon: Refresh, description: '控制媒体库自动同步行为。单个服务器的间隔在服务器编辑中配置。' },
  task: { label: '任务调度', icon: Tickets, description: '任务队列的并发与历史保留策略。' },
  log: { label: '日志', icon: Files, description: '容器日志写在数据目录 logs/ 下，按天切分。' },
  ui: { label: '界面', icon: Setting, description: '默认主题，仅影响未手动切换过的浏览器。' },
  metadata: {
    label: '元数据（TMDB）',
    icon: Collection,
    description: '缺失集检测用 TMDB 的完整剧集与播出日期作为基准。配置后可到「缺失剧集」页扫描。',
  },
  storage: { label: '存储', icon: Files, description: '挂载服务的地址提示，仅作文档参考，不参与文件读写。' },
  preference: {
    label: '搜寻偏好',
    icon: Star,
    description: '设置选片时偏好的画质（4K / 1080p / 杜比视界 / HDR / 高帧率 / 高码率），搜索结果会按偏好优先排序，但不强制过滤。',
  },
  follow: {
    label: '自动追更（P3）',
    icon: Timer,
    description: '开启后按规则定时检查已播出的缺失集，搜索并转存资源，再重新同步媒体库确认入库。',
  },
  ingest: {
    label: '添加入库',
    icon: Download,
    description: '从 TMDB 条目一键添加：搜索 → 自动选优 → 转存 /PanHub/_tmp → 识别重命名 → 移动到正式目录或下载到本地。',
  },
};

// 按常用程度排序：元数据 → 搜寻偏好 → 添加入库 → 自动追更 → 同步 → 任务 → 界面 → 存储 → 日志
const GROUP_ORDER = ['metadata', 'preference', 'ingest', 'follow', 'sync', 'task', 'ui', 'storage', 'log'];

const groups = computed(() => {
  const map = new Map();
  for (const item of settings.value) {
    // resource（PanSou）与 cloud（网盘 Cookie）仅供底层使用/在网盘管理页配置，不在设置页暴露
    if (item.group === 'resource' || item.group === 'cloud') continue;
    if (!map.has(item.group)) {
      const metaInfo = GROUP_META[item.group] || { label: item.group, icon: Setting, description: '' };
      map.set(item.group, { key: item.group, ...metaInfo, items: [] });
    }
    map.get(item.group).items.push(item);
  }
  const list = [...map.values()];
  list.sort((a, b) => {
    const ai = GROUP_ORDER.indexOf(a.key);
    const bi = GROUP_ORDER.indexOf(b.key);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  return list;
});

const activeGroup = ref('sync');
const navGroups = computed(() => [
  ...groups.value,
  { key: 'backup', label: '数据与备份', icon: Files },
]);
const activeGroupObj = computed(() => groups.value.find((group) => group.key === activeGroup.value) || null);

watch(
  groups,
  (list) => {
    if (activeGroup.value === 'backup') return;
    if (!list.some((group) => group.key === activeGroup.value)) {
      activeGroup.value = list[0]?.key || 'backup';
    }
  },
  { immediate: true },
);

const tmdbTesting = ref(false);

async function testTmdb() {
  tmdbTesting.value = true;
  try {
    const result = await api.metadata.test({ apiKey: draft['tmdb.apiKey'] || undefined, baseUrl: draft['tmdb.baseUrl'] || undefined });
    ElMessage.success(`TMDB 连接成功：图片尺寸 ${result.images?.poster_sizes?.slice(0, 3).join(' / ') || '未知'}`);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    tmdbTesting.value = false;
  }
}

const dirtyKeys = computed(() =>
  Object.keys(draft).filter((key) => {
    if (draft[key] === initial[key]) return false;
    const item = settings.value.find((entry) => entry.key === key);
    if (item?.sensitive && draft[key] === '') return false;
    return true;
  }),
);

const dirtyGroups = computed(() => {
  const keys = new Set(dirtyKeys.value);
  const result = new Set();
  for (const item of settings.value) {
    if (keys.has(item.key)) result.add(item.group);
  }
  return result;
});

function setValue(key, value) {
  draft[key] = value;
}

async function load() {
  loading.value = true;
  try {
    const [list, metaInfo] = await Promise.all([api.settings.list(), api.meta()]);
    settings.value = list;
    meta.value = metaInfo;
    app.meta = metaInfo;
    for (const item of list) {
      draft[item.key] = item.type === 'secret' ? '' : item.value;
      initial[item.key] = item.type === 'secret' ? '' : item.value;
    }
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!dirtyKeys.value.length) return;
  saving.value = true;
  try {
    const values = {};
    for (const key of dirtyKeys.value) values[key] = draft[key];
    const result = await api.settings.update(values);
    settings.value = result.settings;
    for (const item of result.settings) {
      initial[item.key] = item.type === 'secret' ? '' : item.value;
      draft[item.key] = item.type === 'secret' ? '' : item.value;
    }
    ElMessage.success(`已保存 ${result.updated.length} 项配置`);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.settings-layout {
  display: grid;
  grid-template-columns: 190px minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.settings-nav {
  position: sticky;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel);
  box-shadow: var(--ph-shadow-sm);
}
.settings-nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 11px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ph-text-2);
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}
.settings-nav-item:hover { background: var(--ph-panel-2); }
.settings-nav-item.active { background: var(--ph-accent-soft); color: var(--ph-accent); font-weight: 600; }
.nav-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ph-accent); flex: none; }
.settings-content { min-width: 0; }
.group-description { font-size: 14px; margin: 0 0 12px; line-height: 1.65; }
.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 11px 0;
  border-bottom: 1px dashed var(--ph-border);
}
.setting-row:last-child {
  border-bottom: none;
}
.setting-label {
  font-size: 15px;
  min-width: 0;
}
.setting-label .ph-muted {
  font-size: 13.5px;
  line-height: 1.55;
  margin-top: 3px;
}
.setting-control {
  flex: none;
  max-width: 58%;
  display: flex;
  justify-content: flex-end;
}
.kv-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: 14px;
}
.kv-list div {
  display: flex;
  justify-content: space-between;
  gap: 16px;
}
.kv-list span {
  color: var(--ph-text-3);
  flex: none;
}
.kv-list b {
  font-weight: 550;
  text-align: right;
  word-break: break-all;
}
.hint-box {
  margin-top: 14px;
  padding: 11px 13px;
  border-radius: 9px;
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-border);
  font-size: 13.5px;
  color: var(--ph-text-2);
  line-height: 1.7;
}
.hint-box code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-3);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 13px;
}
@media (max-width: 900px) {
  .settings-layout {
    grid-template-columns: 1fr;
  }
  .settings-nav {
    position: static;
    flex-direction: row;
    overflow-x: auto;
  }
  .settings-nav-item {
    width: auto;
    flex: none;
    white-space: nowrap;
  }
  .setting-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .setting-control {
    max-width: 100%;
    justify-content: flex-start;
  }
}
</style>
