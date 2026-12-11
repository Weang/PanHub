<template>
  <div>
    <PageHeader title="系统设置" description="配置会持久化到数据库，容器重建不会丢失。带阶段标记的配置项在当前阶段尚未生效。">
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
      <div class="settings-grid">
        <section v-for="group in groups" :key="group.key" class="ph-card">
          <div class="ph-card-head">
            <span class="ph-card-title">
              <el-icon><component :is="group.icon" /></el-icon>
              {{ group.label }}
            </span>
            <div class="ph-row" style="gap: 6px">
              <el-button
                v-if="group.key === 'metadata'"
                size="small"
                :loading="tmdbTesting"
                @click="testTmdb"
              >
                测试 TMDB
              </el-button>
              <span v-if="group.stage" class="ph-chip warn">{{ group.stage }} 阶段</span>
            </div>
          </div>
          <div class="ph-card-body">
            <p v-if="group.description" class="ph-muted" style="font-size: 12.5px; margin: 0 0 12px; line-height: 1.65">
              {{ group.description }}
            </p>

            <div v-for="item in group.items" :key="item.key" class="setting-row">
              <div class="setting-label">
                <div>{{ item.label }}</div>
                <div v-if="item.description" class="ph-muted">{{ item.description }}</div>
                <div class="ph-mono" style="font-size: 10.5px; color: var(--ph-text-3); margin-top: 2px">{{ item.key }}</div>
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

        <section class="ph-card">
          <div class="ph-card-head">
            <span class="ph-card-title">
              <el-icon><Monitor /></el-icon>
              运行环境
            </span>
          </div>
          <div class="ph-card-body">
            <div class="kv-list">
              <div><span>版本</span><b>v{{ meta?.app?.version || '—' }}</b></div>
              <div><span>当前阶段</span><b>{{ meta?.app?.stage || '—' }}</b></div>
              <div><span>运行模式</span><b>{{ meta?.app?.env || '—' }}</b></div>
              <div><span>数据目录</span><b class="ph-mono">{{ meta?.paths?.dataDir || '—' }}</b></div>
              <div><span>日志目录</span><b class="ph-mono">{{ meta?.paths?.logsDir || '—' }}</b></div>
              <div><span>备份目录</span><b class="ph-mono">{{ meta?.paths?.backupsDir || '—' }}</b></div>
              <div><span>数据库大小</span><b>{{ formatBytes(meta?.paths?.dbSize) }}</b></div>
              <div><span>接口超时 / 重试</span><b>{{ meta?.limits?.httpTimeoutMs }}ms / {{ meta?.limits?.httpRetries }} 次</b></div>
              <div><span>任务并发</span><b>{{ meta?.limits?.taskConcurrency }}</b></div>
            </div>
            <div class="hint-box">
              所有数据都在数据目录内：<code>panhub.db</code>（SQLite）、<code>secrets.json</code>（本地加密密钥）、
              <code>logs/</code>。备份时整目录复制即可；迁移到新机器时请一并带上 <code>secrets.json</code>，否则已保存的 API Key 无法解密。
            </div>
          </div>
        </section>

        <section class="ph-card">
          <div class="ph-card-head">
            <span class="ph-card-title">
              <el-icon><List /></el-icon>
              功能阶段
            </span>
          </div>
          <div class="ph-card-body">
            <div v-for="(feature, key) in meta?.features || {}" :key="key" class="feature-row">
              <span class="feature-name">{{ featureLabel(key) }}</span>
              <span class="ph-chip" :class="feature.available ? 'success' : ''">{{ feature.stage }}</span>
              <span class="ph-muted feature-note">{{ feature.available ? '已实现' : feature.reason || '未实现' }}</span>
            </div>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Cloudy,
  Collection,
  Files,
  List,
  Monitor,
  Refresh,
  Setting,
  Tickets,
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
  resource: { label: '资源搜索（PanSou）', icon: List, description: 'PanSou 提供影视资源搜索能力，将在 P2 阶段接入。', stage: 'P2' },
  cloud: { label: '网盘（夸克）', icon: Cloudy, description: '夸克网盘转存与目录管理，将在 P2 阶段接入。', stage: 'P2' },
  storage: { label: '存储与 STRM', icon: Files, description: 'STRM 输出与本地存储工作流，将在 P2/P3 阶段实现。', stage: 'P2' },
};

const FEATURE_LABELS = {
  librarySync: '媒体库同步',
  metadataTmdb: 'TMDB 元数据',
  missingEpisodes: '缺失剧集检测',
  resourceSearch: 'PanSou 资源搜索',
  cloudStorage: '夸克网盘',
  autoFollow: '自动追更',
  organizer: '文件整理 / STRM',
  auth: '用户认证',
};

const groups = computed(() => {
  const map = new Map();
  for (const item of settings.value) {
    if (!map.has(item.group)) {
      const metaInfo = GROUP_META[item.group] || { label: item.group, icon: Setting, description: '' };
      map.set(item.group, { key: item.group, ...metaInfo, items: [] });
    }
    map.get(item.group).items.push(item);
  }
  return [...map.values()];
});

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

function featureLabel(key) {
  return FEATURE_LABELS[key] || key;
}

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
.settings-grid {
  columns: 3;
  column-gap: 14px;
}
.settings-grid > section {
  break-inside: avoid;
  margin-bottom: 14px;
  display: inline-block;
  width: 100%;
}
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
  font-size: 13px;
  min-width: 0;
}
.setting-label .ph-muted {
  font-size: 11.5px;
  line-height: 1.55;
  margin-top: 2px;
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
  font-size: 12.5px;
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
  font-size: 11.8px;
  color: var(--ph-text-2);
  line-height: 1.7;
}
.hint-box code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-3);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
}
.feature-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px dashed var(--ph-border);
  font-size: 12.5px;
}
.feature-row:last-child {
  border-bottom: none;
}
.feature-name {
  min-width: 128px;
  font-weight: 550;
}
.feature-note {
  font-size: 11.5px;
  flex: 1;
  min-width: 0;
  text-align: right;
}
@media (max-width: 1280px) {
  .settings-grid {
    columns: 2;
  }
}
@media (max-width: 900px) {
  .settings-grid {
    columns: 1;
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
