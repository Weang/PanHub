<template>
  <div>
    <PageHeader title="自动追更" description="为在追的剧集配置规则：定时检查已播出的缺失集，搜索并转存合适资源，再重新同步媒体库确认入库。">
      <template #actions>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon><span>刷新</span>
        </el-button>
        <el-button :loading="checking" @click="checkNow">
          <el-icon><Timer /></el-icon><span>立即检查</span>
        </el-button>
        <el-button type="primary" @click="openCreate">
          <el-icon><Plus /></el-icon><span>新建规则</span>
        </el-button>
      </template>
    </PageHeader>

    <el-collapse v-model="prefsOpen" class="ph-card" style="margin-bottom: 14px">
      <el-collapse-item name="prefs">
        <template #title>
          <span class="ph-row" style="gap: 8px; width: 100%">
            <span class="ph-card-title"><el-icon><Setting /></el-icon>追更偏好设置</span>
            <span class="ph-chip" :class="globalEnabled ? 'accent' : ''">
              总开关：{{ globalEnabled ? '已开启' : '已关闭' }}
            </span>
            <span class="ph-chip">{{ settings.follow.checkIntervalMinutes }} 分钟检查一次</span>
            <span class="ph-spacer" />
            <span class="ph-muted" style="font-size: 12px">新建规则默认继承这些偏好，也可到「系统设置」修改</span>
          </span>
        </template>
        <div class="pref-grid">
          <div class="pref-item">
            <span>启用自动追更</span>
            <el-switch v-model="settings.follow.enabled" />
          </div>
          <div class="pref-item">
            <span>检查间隔（分钟）</span>
            <el-input-number v-model="settings.follow.checkIntervalMinutes" :min="30" :max="10080" />
          </div>
          <div class="pref-item">
            <span>每次最多转存</span>
            <el-input-number v-model="settings.follow.maxTransfersPerRun" :min="1" :max="20" />
          </div>
          <div class="pref-item">
            <span>最低分辨率</span>
            <el-select v-model="settings.follow.minResolution" clearable placeholder="不限">
              <el-option label="720p 及以上" value="720p" />
              <el-option label="1080p 及以上" value="1080p" />
              <el-option label="2160p（4K）" value="2160p" />
            </el-select>
          </div>
          <div class="pref-item">
            <span>编码偏好</span>
            <el-select v-model="settings.follow.preferredCodec" clearable placeholder="不限">
              <el-option label="H265 / HEVC" value="H265" />
              <el-option label="H264" value="H264" />
            </el-select>
          </div>
          <div class="pref-item">
            <span>允许整季合集</span>
            <el-switch v-model="settings.follow.allowCollection" />
          </div>
          <div class="pref-item">
            <span>自动转存</span>
            <el-switch v-model="settings.follow.autoTransfer" />
          </div>
          <div class="pref-item">
            <span>转存后同步确认</span>
            <el-switch v-model="settings.follow.autoScan" />
          </div>
          <div class="pref-item">
            <span>转存后重新同步媒体库</span>
            <el-switch v-model="settings.follow.confirmSync" />
          </div>
        </div>
        <div class="ph-row" style="justify-content: flex-end; margin-top: 12px; gap: 8px">
          <el-button link type="primary" @click="$router.push('/settings')">更多设置</el-button>
          <el-button type="primary" :loading="savingPrefs" @click="savePreferences">保存偏好</el-button>
        </div>
      </el-collapse-item>
    </el-collapse>

    <div class="ph-grid cols-4">
      <StatCard label="规则总数" :value="rules.length" :icon="List" format />
      <StatCard label="已启用" :value="enabledCount" :icon="CircleCheck" tone="success" format />
      <StatCard label="存在缺失集" :value="withMissingCount" :icon="Warning" tone="danger" format />
      <StatCard label="最近运行" :value="lastRunText" :icon="Clock" />
    </div>

    <section class="ph-card" style="margin-top: 14px">
      <div class="ph-card-head">
        <span class="ph-card-title"><el-icon><List /></el-icon>追更规则</span>
        <span class="ph-muted" style="font-size: 12px">每条规则对应一部剧；同一部剧只能有一条规则</span>
      </div>
      <div class="ph-card-body">
        <div v-if="loading" class="ph-muted" style="padding: 16px 0">加载中…</div>
        <template v-else-if="rules.length">
          <article v-for="rule in rules" :key="rule.id" class="rule-row">
            <div class="rule-main">
              <div class="rule-title">
                {{ rule.mediaItem?.title || `剧集 #${rule.mediaItemId}` }}
                <span v-if="rule.mediaItem?.year" class="ph-chip">{{ rule.mediaItem.year }}</span>
                <el-tag :type="rule.enabled ? 'success' : 'info'" size="small" effect="dark">
                  {{ rule.enabled ? '已启用' : '已停用' }}
                </el-tag>
              </div>
              <div class="rule-sub">
                关键词：{{ rule.keyword || '自动使用剧名' }} ·
                {{ rule.minResolution ? `最低 ${rule.minResolution}` : '分辨率不限' }} ·
                {{ rule.preferredCodec || '编码不限' }} ·
                上次检查：{{ rule.lastCheckedAt ? fromNow(rule.lastCheckedAt) : '从未检查' }}
              </div>
              <div class="rule-sub">
                最近状态：<span :class="statusClass(rule.lastStatus)">{{ statusText(rule.lastStatus) }}</span>
                <template v-if="rule.lastError"> · {{ rule.lastError }}</template>
                <template v-if="rule.lastMatchedEpisode"> · 最近匹配 {{ rule.lastMatchedEpisode }}</template>
              </div>
            </div>
            <div class="rule-side">
              <span v-if="rule.mediaItem?.missingEpisodes" class="ph-chip danger">
                缺 {{ rule.mediaItem.missingEpisodes }} 集
              </span>
              <span v-else class="ph-chip">无缺失</span>
              <div class="rule-actions">
                <el-button size="small" @click="openPreview(rule)">预览补集</el-button>
                <el-button size="small" @click="openHistory(rule)">运行记录</el-button>
                <el-button size="small" @click="openEdit(rule)">编辑</el-button>
                <el-button size="small" type="primary" plain :loading="runningId === rule.id" @click="runRule(rule)">立即运行</el-button>
                <el-button size="small" type="danger" plain @click="removeRule(rule)">删除</el-button>
              </div>
            </div>
          </article>
        </template>
        <EmptyState
          v-else
          :icon="List"
          title="还没有追更规则"
          description="点击右上角「新建规则」，为一部在追的剧集配置搜索与转存策略。"
        />
      </div>
    </section>

    <el-dialog v-model="dialogVisible" :title="editing ? '编辑追更规则' : '添加追更剧集'" width="min(480px, 94vw)">
      <el-form :model="form" label-width="120px">
        <el-form-item label="剧集" required>
          <el-select
            v-model="form.mediaItemId"
            filterable
            clearable
            placeholder="选择一部电视剧"
            :disabled="Boolean(editing)"
            style="width: 100%"
          >
            <el-option v-for="item in seriesOptions" :key="item.id" :label="item.title + (item.year ? ` (${item.year})` : '')" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="editing" label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
        <el-form-item label="搜索关键词">
          <el-input v-model="form.keyword" placeholder="留空则自动使用剧名" maxlength="200" />
        </el-form-item>
      </el-form>
      <div class="ph-muted" style="font-size: 12px">
        分辨率、编码、合集等偏好统一在上方「追更偏好设置」中配置，新建规则自动继承。
      </div>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveRule">保存</el-button>
      </template>
    </el-dialog>

    <el-drawer v-model="previewVisible" title="补集预览" size="min(640px, 94vw)">
      <div v-if="previewLoading" class="ph-muted" style="padding: 16px 0">搜索中…</div>
      <template v-else-if="preview">
        <div class="ph-row wrap" style="gap: 6px">
          <span class="ph-chip accent">{{ preview.mediaItem?.title }}</span>
          <span class="ph-chip danger">缺失 {{ preview.missing }} 集</span>
          <span class="ph-chip">关键词 {{ preview.keyword }}</span>
        </div>
        <div class="ph-muted" style="font-size: 12px; margin: 10px 0">{{ preview.note }}</div>

        <div v-for="group in preview.groups" :key="group.seasonNumber" class="preview-block">
          <div class="preview-head">
            <strong>{{ group.seasonNumber === 0 ? '特别篇' : `第 ${group.seasonNumber} 季` }}</strong>
            <span class="ph-chip warn">
              缺 {{ group.missing.map((n) => `E${String(n).padStart(2, '0')}`).join(' / ') }}
            </span>
          </div>
          <div class="candidate">
            <div class="candidate-title">{{ group.best.title }}</div>
            <div class="candidate-meta">
              覆盖 {{ group.best.covered.map((n) => `E${String(n).padStart(2, '0')}`).join(', ') }} ·
              覆盖率 {{ Math.round(group.best.coverage * 100) }}% ·
              评分 {{ group.best.score }} ·
              {{ group.best.resolution || '分辨率未知' }} / {{ group.best.codec || '编码未知' }}
            </div>
          </div>
          <div v-for="alt in group.alternatives" :key="alt.title" class="candidate alt">
            <div class="candidate-title">备选：{{ alt.title }}</div>
            <div class="candidate-meta">覆盖率 {{ Math.round(alt.coverage * 100) }}% · 评分 {{ alt.score }}</div>
          </div>
        </div>
        <EmptyState v-if="!preview.groups.length" :icon="Search" title="没有合适的候选资源" :description="preview.note" />
      </template>
      <template #footer>
        <el-button @click="previewVisible = false">关闭</el-button>
        <el-button v-if="preview?.groups?.length" type="primary" :loading="supplementing" @click="supplementFromPreview">
          立即补集
        </el-button>
      </template>
    </el-drawer>

    <el-drawer v-model="historyVisible" title="运行记录" size="min(680px, 94vw)">
      <div v-if="historyLoading" class="ph-muted" style="padding: 16px 0">加载中…</div>
      <template v-else-if="history.length">
        <div v-for="run in history" :key="run.id" class="history-row">
          <div class="history-head">
            <span class="ph-chip" :class="statusClass(run.status)">{{ statusText(run.status) }}</span>
            <span class="ph-muted" style="font-size: 12px">{{ fromNow(run.createdAt) }} · {{ run.kind === 'supplement' ? '手动补集' : '自动追更' }}</span>
          </div>
          <div class="history-body">
            缺失 {{ run.beforeMissing }} 集<template v-if="run.afterMissing !== null"> → {{ run.afterMissing }} 集</template>
            <span v-if="run.message"> · {{ run.message }}</span>
          </div>
          <div v-if="run.selectedResources?.length" class="history-body ph-muted">
            候选：{{ run.selectedResources.map((item) => item.title).join('；') }}
          </div>
        </div>
      </template>
      <EmptyState v-else :icon="Clock" title="暂无运行记录" description="规则执行或手动补集后，这里会记录每一步结果。" />
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  CircleCheck,
  Clock,
  List,
  Plus,
  Refresh,
  Search,
  Setting,
  Timer,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { fromNow } from '../utils/format.js';

const loading = ref(true);
const checking = ref(false);
const saving = ref(false);
const runningId = ref(null);
const rules = ref([]);
const seriesOptions = ref([]);
const globalEnabled = ref(false);
const settings = reactive({
  follow: {
    enabled: false,
    checkIntervalMinutes: 360,
    maxTransfersPerRun: 3,
    confirmSync: true,
    minResolution: '1080p',
    preferredCodec: '',
    allowCollection: false,
    autoTransfer: true,
    autoScan: true,
  },
});
const prefsOpen = ref([]);
const savingPrefs = ref(false);

const dialogVisible = ref(false);
const editing = ref(null);
const form = reactive(emptyForm());
const previewVisible = ref(false);
const previewLoading = ref(false);
const preview = ref(null);
const previewRule = ref(null);
const supplementing = ref(false);
const historyVisible = ref(false);
const historyLoading = ref(false);
const history = ref([]);

function emptyForm() {
  return {
    mediaItemId: null,
    keyword: '',
    enabled: true,
  };
}

const enabledCount = computed(() => rules.value.filter((item) => item.enabled).length);
const withMissingCount = computed(() => rules.value.filter((item) => item.mediaItem?.missingEpisodes > 0).length);
const lastRunText = computed(() => {
  const dates = rules.value.map((item) => item.lastRunAt).filter(Boolean).sort();
  return dates.length ? fromNow(dates[dates.length - 1]) : '—';
});

function statusText(status) {
  return {
    running: '执行中',
    confirming: '确认入库中',
    completed: '已确认',
    skipped: '已跳过',
    failed: '失败',
    pending: '等待中',
  }[status] || '未运行';
}

function statusClass(status) {
  if (status === 'completed') return 'accent';
  if (status === 'failed') return 'danger';
  if (status === 'running' || status === 'confirming' || status === 'pending') return 'warn';
  return '';
}

async function load() {
  loading.value = true;
  try {
    const [ruleData, allSettings, media] = await Promise.all([
      api.follow.rules({ pageSize: 100 }),
      api.settings.list(),
      api.media.list({ type: 'series', pageSize: 200, sort: 'title' }),
    ]);
    rules.value = ruleData.items;
    seriesOptions.value = media.items;
    for (const item of allSettings) {
      if (!item.key?.startsWith('follow.')) continue;
      const [, field] = item.key.split('.');
      settings.follow[field] = item.value;
      if (item.key === 'follow.enabled') globalEnabled.value = Boolean(item.value);
    }
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

async function savePreferences() {
  savingPrefs.value = true;
  try {
    const values = {};
    for (const [field, value] of Object.entries(settings.follow)) values[`follow.${field}`] = value;
    await api.settings.update(values);
    globalEnabled.value = Boolean(settings.follow.enabled);
    ElMessage.success('追更偏好已保存，新建规则会自动继承');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    savingPrefs.value = false;
  }
}

async function checkNow() {
  checking.value = true;
  try {
    const result = await api.follow.check();
    ElMessage.success(result.deduplicated ? '已有检查任务在执行' : '检查任务已入队，可在任务中心查看');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    checking.value = false;
  }
}

function openCreate() {
  editing.value = null;
  Object.assign(form, emptyForm());
  dialogVisible.value = true;
}

function openEdit(rule) {
  editing.value = rule;
  Object.assign(form, {
    mediaItemId: rule.mediaItemId,
    keyword: rule.keyword || '',
    enabled: rule.enabled,
  });
  dialogVisible.value = true;
}

async function saveRule() {
  if (!form.mediaItemId) {
    ElMessage.warning('请选择剧集');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      keyword: form.keyword || null,
    };
    if (editing.value) payload.enabled = form.enabled;
    if (editing.value) {
      await api.follow.updateRule(editing.value.id, payload);
      ElMessage.success('规则已更新');
    } else {
      await api.follow.createRule({ ...payload, mediaItemId: form.mediaItemId });
      ElMessage.success('规则已创建');
    }
    dialogVisible.value = false;
    await load();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    saving.value = false;
  }
}

async function removeRule(rule) {
  try {
    await ElMessageBox.confirm(`确定删除「${rule.mediaItem?.title || rule.mediaItemId}」的追更规则吗？`, '删除规则', {
      type: 'warning',
    });
    await api.follow.deleteRule(rule.id);
    ElMessage.success('规则已删除');
    await load();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message);
  }
}

async function runRule(rule) {
  runningId.value = rule.id;
  try {
    const result = await api.follow.runRule(rule.id, { force: true });
    ElMessage.success(result.deduplicated ? '已有补集任务在执行' : '补集任务已入队');
    await load();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    runningId.value = null;
  }
}

async function openPreview(rule) {
  previewRule.value = rule;
  preview.value = null;
  previewVisible.value = true;
  previewLoading.value = true;
  try {
    preview.value = await api.follow.preview(rule.mediaItemId);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    previewLoading.value = false;
  }
}

async function supplementFromPreview() {
  const id = previewRule.value?.mediaItemId || preview.value?.mediaItem?.id;
  if (!id) return;
  supplementing.value = true;
  try {
    const result = await api.follow.supplement({ mediaItemId: id });
    ElMessage.success(result.deduplicated ? '已有补集任务在执行' : '补集任务已入队');
    previewVisible.value = false;
    await load();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    supplementing.value = false;
  }
}

async function openHistory(rule) {
  historyVisible.value = true;
  historyLoading.value = true;
  try {
    const data = await api.follow.runs({ ruleId: rule?.id, pageSize: 50 });
    history.value = data.items;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    historyLoading.value = false;
  }
}

let unsubscribe = null;
let timer = null;
function scheduleRefresh() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    load();
  }, 1000);
}

onMounted(() => {
  load();
  unsubscribe = onServerEvent((type) => {
    if (type === 'task.updated' || type === 'library.synced') scheduleRefresh();
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
});
</script>

<style scoped>
.rule-row {
  display: flex;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--ph-border);
}
.rule-row:last-child {
  border-bottom: none;
}
.rule-main {
  flex: 1;
  min-width: 0;
}
.rule-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  flex-wrap: wrap;
}
.rule-sub {
  font-size: 12px;
  color: var(--ph-text-3);
  margin-top: 5px;
}
.rule-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  flex: none;
}
.rule-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.preview-block {
  margin-top: 16px;
}
.preview-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.candidate {
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  padding: 10px 12px;
  background: var(--ph-panel-2);
  margin-bottom: 8px;
}
.candidate.alt {
  opacity: 0.75;
}
.candidate-title {
  font-size: 13px;
  font-weight: 600;
}
.candidate-meta {
  font-size: 12px;
  color: var(--ph-text-3);
  margin-top: 4px;
}
.history-row {
  border-bottom: 1px solid var(--ph-border);
  padding: 10px 0;
}
.history-row:last-child {
  border-bottom: none;
}
.history-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.history-body {
  font-size: 12px;
  color: var(--ph-text-2);
  margin-top: 6px;
}
@media (max-width: 900px) {
  .rule-row {
    flex-direction: column;
  }
  .rule-side {
    align-items: flex-start;
  }
  .rule-actions {
    justify-content: flex-start;
  }
}
.pref-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px 18px;
  padding: 14px 4px 4px;
}
.pref-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  color: var(--ph-text-2);
}
.pref-item .el-select,
.pref-item .el-input-number {
  width: 130px;
}
</style>
