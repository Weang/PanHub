<template>
  <div class="settings-page">
    <PageHeader title="系统设置" description="所有配置集中展示，修改后统一保存；配置会持久化到数据库，容器重建不会丢失。" />

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="8" animated />
    </div>

    <template v-else>
      <div class="settings-stack">
        <section
          v-for="group in groups"
          :key="group.key"
          class="ph-card"
          :class="{ 'is-focused': String(route.query.group || '') === group.key }"
          :data-group="group.key"
          style="margin-bottom: 14px"
        >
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
              <el-button
                v-if="group.key === 'webhook'"
                size="small"
                type="primary"
                plain
                :loading="webhookTesting"
                title="发送 ingest.completed 示例事件，会触发下游自动化（如 LitePan 刷新 STRM）"
                @click="testWebhook"
              >
                测试入库通知
              </el-button>
            </div>
          </div>
          <div class="ph-card-body">
            <p v-if="group.description" class="ph-muted group-description">{{ group.description }}</p>
            <div v-if="group.key === 'search'" class="hint-box search-pansou-hint">
              建议本地部署 PanSou，避免公开实例限流或不可用，搜索更稳定。
              Git 地址：<a href="https://github.com/fish2018/pansou" target="_blank" rel="noopener">https://github.com/fish2018/pansou</a>
              （一体化镜像版：<a href="https://github.com/fish2018/pansou-web" target="_blank" rel="noopener">https://github.com/fish2018/pansou-web</a>）
            </div>

            <SearchPreference
              v-if="group.key === 'preference'"
              v-model="draft"
              key-prefix="preference."
              show-block-cam
            />
            <div v-for="item in group.key === 'preference' ? [] : group.items" :key="item.key" class="setting-row">
              <div class="setting-label">
                <div>{{ item.label }}</div>
                <div v-if="item.description" class="ph-muted">{{ item.description }}</div>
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
                  <el-option
                    v-for="option in item.options"
                    :key="optionValue(option)"
                    :label="optionLabel(option)"
                    :value="optionValue(option)"
                  />
                </el-select>
                <el-select
                  v-else-if="item.type === 'timePoints'"
                  :model-value="draft[item.key] || []"
                  multiple
                  collapse-tags
                  collapse-tags-tooltip
                  :max-collapse-tags="4"
                  placeholder="选择检查时间点"
                  style="width: 100%"
                  @update:model-value="setValue(item.key, $event)"
                >
                  <el-option v-for="h in 24" :key="h" :label="`${String(h).padStart(2, '0')}:00`" :value="h" />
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
                <div v-else-if="isDirKey(item.key)" class="dir-control">
                  <div class="dir-input-row">
                    <el-input
                      :model-value="draft[item.key]"
                      placeholder="例如 /media/movies（容器内路径）"
                      @update:model-value="setValue(item.key, $event)"
                    />
                    <el-button :icon="Folder" @click="openDirPicker(item.key)">选择文件夹</el-button>
                  </div>
                  <div class="path-feedback">
                    <div class="ph-muted">{{ DIR_PATH_HINT }}</div>
                    <div v-if="pathState(item.key).state === 'invalid'" class="path-error">{{ pathState(item.key).message }}</div>
                    <div v-else-if="pathState(item.key).state === 'valid'" class="ph-muted">{{ pathState(item.key).message }}</div>
                  </div>
                </div>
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
      </div>
    </template>

    <LocalDirPickerDialog
      v-model="dirPickerVisible"
      :initial-path="draft[dirPickerKey] || ''"
      @select="onDirSelected"
    />

    <div class="settings-savebar">
      <div class="settings-savebar-inner">
        <span class="savebar-hint">
          <template v-if="dirtyKeys.length">有 {{ dirtyKeys.length }} 项修改尚未保存</template>
          <template v-else>所有修改均已保存</template>
        </span>
        <el-button type="primary" :disabled="!dirtyKeys.length" :loading="saving" @click="save">
          保存修改<template v-if="dirtyKeys.length">（{{ dirtyKeys.length }}）</template>
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Bell,
  Collection,
  Download,
  Files,
  Folder,
  Operation,
  Search,
  Timer,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import LocalDirPickerDialog from '../components/LocalDirPickerDialog.vue';
import SearchPreference from '../components/SearchPreference.vue';
import { api } from '../api/index.js';
import { useAppStore } from '../stores/app.js';
import { formatBytes } from '../utils/format.js';
import { DIR_PATH_HINT, validateLocalDirPath } from '../utils/localPath.js';

// select 选项兼容两种格式：字符串项（值=标签）与 { value, label } 对象项（值/标签分离，用于中文标签存英文值）
const optionValue = (option) => (option && typeof option === 'object' ? option.value : option);
const optionLabel = (option) => (option && typeof option === 'object' ? option.label : option);

const app = useAppStore();
const route = useRoute();
const loading = ref(true);
const saving = ref(false);
const settings = ref([]);
const meta = ref(null);
const draft = reactive({});
const initial = reactive({});

const GROUP_META = {
  metadata: {
    label: '元数据（TMDB）',
    icon: Collection,
    description: '缺失集检测用 TMDB 的完整剧集与播出日期作为基准。配置后可到「缺失剧集」页扫描。',
  },
  search: {
    label: '搜索设置',
    icon: Search,
    description: '配置资源搜索渠道。PanHub 统一使用 PanSou 搜索，默认用公开实例，可改填自建地址。',
  },
  preference: {
    label: '搜寻偏好',
    icon: Operation,
    description: '添加入库、补缺失集、自动追更统一使用这里的偏好选优，勾选即优先；不勾选杜比视界会直接排除杜比视界资源。',
  },
  download: {
    label: '下载设置',
    icon: Download,
    description: '下载到本地媒体目录时使用。留空时仍可在入库弹窗临时填写下载路径。',
  },
  follow: {
    label: '追更设置',
    icon: Timer,
    description: '控制自动追更的检查节奏：选择检查频率（剧集更新当天 / 每天 / 每周 / 每月）与每天的检查时间点。',
  },
  webhook: {
    label: 'Webhook 通知',
    icon: Bell,
    description: '入库整理成功（有文件移动）后自动向指定地址发送 POST 通知，可对接 LitePan 自动刷新 STRM，或飞书、钉钉、企业微信机器人、n8n 等自动化流程。「测试入库通知」会发送 ingest.completed 示例事件，可能触发下游联动。',
  },
};

// 展示顺序：元数据 → 搜索 → 搜寻偏好 → 下载 → 追更 → Webhook 通知。
// 添加入库、同步设置、网盘、资源等分组不在设置页展示（相关项在各自业务页配置）。
const GROUP_ORDER = ['metadata', 'search', 'preference', 'download', 'follow', 'webhook'];
const HIDDEN_GROUPS = new Set(['resource', 'cloud', 'ingest', 'sync']);

const groups = computed(() => {
  const map = new Map();
  for (const item of settings.value) {
    if (HIDDEN_GROUPS.has(item.group)) continue;
    if (!map.has(item.group)) {
      const metaInfo = GROUP_META[item.group] || { label: item.group, icon: Files, description: '' };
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

// 本地目录类设置项：可手填绝对路径，也可用服务端目录浏览弹框选择（浏览器本身拿不到绝对路径）
const DIR_KEYS = new Set(['local.movieDir', 'local.tvDir']);
const isDirKey = (key) => DIR_KEYS.has(key);
const pathState = (key) => validateLocalDirPath(draft[key]);

const dirPickerVisible = ref(false);
const dirPickerKey = ref('');
function openDirPicker(key) {
  dirPickerKey.value = key;
  dirPickerVisible.value = true;
}
function onDirSelected(selectedPath) {
  if (!dirPickerKey.value) return;
  setValue(dirPickerKey.value, selectedPath);
}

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

const webhookTesting = ref(false);

async function testWebhook() {
  webhookTesting.value = true;
  try {
    // 草稿值优先；secret / headers 留空时不传，让后端沿用已保存配置（敏感字段不回显）
    const payload = {};
    if (draft['webhook.url']) payload.url = draft['webhook.url'];
    if (draft['webhook.secret']) payload.secret = draft['webhook.secret'];
    if (draft['webhook.headers']) payload.headers = draft['webhook.headers'];
    const result = await api.settings.testWebhook(payload);
    let detail = `HTTP ${result.status}`;
    try {
      const resp = JSON.parse(result.responseBody || '{}');
      if (typeof resp.matched === 'number') {
        const names = Array.isArray(resp.triggered) ? resp.triggered.map((item) => item.name).filter(Boolean) : [];
        detail += `，命中 ${resp.matched} 条联动${names.length ? `（${names.join('、')}）` : '，请检查接收端事件名'}`;
      }
    } catch {
      // 响应体不是 JSON 或已截断时只展示 HTTP 状态
    }
    ElMessage.success(`测试成功：已发送入库示例事件（${detail}）`);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    webhookTesting.value = false;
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

const invalidDirKeys = computed(() =>
  dirtyKeys.value.filter((key) => isDirKey(key) && !pathState(key).valid),
);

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
  if (invalidDirKeys.value.length) {
    ElMessage.warning('本地目录必须是绝对路径，请修正后再保存（Docker 下填写容器内路径）');
    return;
  }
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

// 关闭/刷新标签页：浏览器只支持原生提示，无法自定义文案。
function handleBeforeUnload(event) {
  if (!dirtyKeys.value.length) return;
  event.preventDefault();
  event.returnValue = '';
}

// 应用内跳转（点击导航、浏览器后退/前进等）：有未保存修改时先确认，取消则阻止离开。
onBeforeRouteLeave(async () => {
  if (!dirtyKeys.value.length) return true;
  try {
    await ElMessageBox.confirm(
      '当前有修改尚未保存，离开后这些修改会丢失。确定要离开吗？',
      '有未保存的修改',
      {
        type: 'warning',
        confirmButtonText: '放弃修改并离开',
        cancelButtonText: '继续编辑',
      },
    );
    return true;
  } catch {
    return false;
  }
});

async function focusGroupFromQuery() {
  const group = String(route.query.group || '').trim();
  if (!group) return;
  await nextTick();
  const target = document.querySelector(`[data-group="${group}"]`);
  target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

onMounted(async () => {
  await load();
  focusGroupFromQuery();
  window.addEventListener('beforeunload', handleBeforeUnload);
});
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload);
});
</script>

<style scoped>
.settings-page { padding-bottom: 64px; }
.ph-card.is-focused {
  border-color: var(--ph-accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ph-accent) 35%, transparent);
}
.settings-savebar {
  position: fixed;
  left: var(--ph-sidebar-width);
  right: 0;
  bottom: 0;
  z-index: 15;
  border-top: 1px solid var(--ph-border);
  background: color-mix(in srgb, var(--ph-panel) 88%, transparent);
  backdrop-filter: saturate(180%) blur(12px);
}
.settings-savebar-inner {
  max-width: 1520px;
  margin: 0 auto;
  padding: 11px 24px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
}
.savebar-hint {
  font-size: 14.5px;
  color: var(--ph-text-3);
}
@media (max-width: 900px) {
  .settings-savebar { left: 0; }
  .settings-savebar-inner { padding: 10px 14px; }
}
.settings-stack { display: flex; flex-direction: column; }
.dir-control { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.dir-input-row { display: flex; align-items: center; gap: 8px; }
.dir-input-row .el-input { flex: 1; min-width: 0; }
.dir-input-row .el-button { flex-shrink: 0; }
.path-feedback { font-size: 14.5px; line-height: 1.6; }
.path-error { color: var(--ph-danger); }
.path-feedback code { font-family: var(--ph-mono); }
.group-description { font-size: 16px; margin: 0 0 12px; line-height: 1.65; }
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
  font-size: 17px;
  min-width: 0;
}
.setting-label .ph-muted {
  font-size: 15.5px;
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
  font-size: 16px;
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
  font-size: 15.5px;
  color: var(--ph-text-2);
  line-height: 1.7;
}
.search-pansou-hint {
  margin-top: 0;
  margin-bottom: 14px;
  font-size: 14.5px;
}
.search-pansou-hint a {
  color: var(--ph-accent);
  word-break: break-all;
}
.hint-box code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-3);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 15px;
}
@media (max-width: 900px) {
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
