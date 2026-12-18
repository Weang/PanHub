<template>
  <div>
    <PageHeader title="自动追更" description="为连载中的剧集开启追更：定时检查已播出的缺失集，搜索并转存合适资源，再重新同步媒体库确认入库。">
      <template #actions>
        <el-button :loading="checking" @click="openCheck">
          <el-icon><Timer /></el-icon><span>立即检查</span>
        </el-button>
        <el-button type="primary" @click="openCreate">
          <el-icon><Plus /></el-icon><span>新建追更</span>
        </el-button>
      </template>
    </PageHeader>

    <section class="ph-card" style="margin-top: 14px">
      <div class="ph-card-head">
        <span class="ph-card-title"><el-icon><List /></el-icon>正在追更</span>
        <span class="ph-muted" style="font-size: 14px">每部剧只保留一条追更；同一部剧不能重复添加</span>
      </div>
      <div class="ph-card-body">
        <div v-if="loading" class="ph-muted" style="padding: 16px 0">加载中…</div>
        <template v-else-if="rules.length">
          <div class="follow-grid">
            <div v-for="rule in rules" :key="rule.id" class="follow-card">
              <MediaPoster :item="posterOf(rule)" @click="openLocal(rule)" />
              <div class="follow-status">
                <el-tag :type="rule.enabled ? 'success' : 'info'" size="small" effect="dark">
                  {{ rule.enabled ? '已启用' : '已停用' }}
                </el-tag>
                <span class="ph-muted">缺 {{ rule.mediaItem?.missingEpisodes || 0 }} 集</span>
              </div>
              <div class="follow-meta">
                {{ rule.minResolution ? `最低 ${rule.minResolution}` : '分辨率不限' }} ·
                上次检查：{{ rule.lastCheckedAt ? fromNow(rule.lastCheckedAt) : '从未' }}
              </div>
              <div class="follow-actions">
                <el-button size="small" @click="openPreview(rule)">预览</el-button>
                <el-button size="small" @click="openHistory(rule)">记录</el-button>
                <el-button size="small" @click="openEdit(rule)">编辑</el-button>
                <el-button size="small" type="primary" plain :loading="runningId === rule.id" @click="runRule(rule)">运行</el-button>
                <el-button size="small" type="danger" plain @click="removeRule(rule)">取消追更</el-button>
              </div>
            </div>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="List"
          title="还没有追更"
          description="点击右上角「新建追更」，为一部连载中的剧集开启自动追更。"
        />
      </div>
    </section>

    <el-dialog v-model="dialogVisible" :title="editing ? '编辑追更' : '新建追更'" width="min(480px, 94vw)">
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
      <div class="section-label" style="margin: 4px 0 8px">搜寻偏好</div>
      <SearchPreference v-model="searchPref" />
      <div class="ph-muted" style="font-size: 14px; margin-top: 8px">
        勾选的画质偏好会记住，新建追更时自动采用。
      </div>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveRule">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="checkVisible" title="立即检查" width="min(520px, 94vw)">
      <div class="ph-muted" style="font-size: 14.5px; margin-bottom: 10px">
        选择要检查的连载剧集，系统将搜索缺失集并补集。默认全选。
      </div>
      <div class="check-select-head">
        <el-checkbox
          :model-value="checkSelected.length === ongoingSeries.length && ongoingSeries.length > 0"
          :indeterminate="checkSelected.length > 0 && checkSelected.length < ongoingSeries.length"
          @change="toggleAllCheck"
        >全选</el-checkbox>
        <span class="ph-muted" style="font-size: 14px">已选 {{ checkSelected.length }} / {{ ongoingSeries.length }}</span>
      </div>
      <div class="check-list">
        <el-checkbox-group v-model="checkSelected" class="check-group">
          <el-checkbox v-for="item in ongoingSeries" :key="item.id" :value="item.id" class="check-item">
            <span class="check-title">{{ item.title }}<span v-if="item.year" class="check-year"> ({{ item.year }})</span></span>
          </el-checkbox>
        </el-checkbox-group>
        <div v-if="!ongoingSeries.length" class="ph-muted" style="font-size: 14.5px; padding: 12px 0">没有连载中的剧集</div>
      </div>
      <template #footer>
        <el-button @click="checkVisible = false">取消</el-button>
        <el-button type="primary" :loading="checking" :disabled="!checkSelected.length" @click="confirmCheck">
          开始检查（{{ checkSelected.length }}）
        </el-button>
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
        <div class="ph-muted" style="font-size: 14px; margin: 10px 0">{{ preview.note }}</div>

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
            <span class="ph-muted" style="font-size: 14px">{{ fromNow(run.createdAt) }} · {{ run.kind === 'supplement' ? '手动补集' : '自动追更' }}</span>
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
      <EmptyState v-else :icon="Clock" title="暂无运行记录" description="追更执行或手动补集后，这里会记录每一步结果。" />
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Clock,
  List,
  Plus,
  Search,
  Timer,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaPoster from '../components/MediaPoster.vue';
import SearchPreference from '../components/SearchPreference.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { fromNow } from '../utils/format.js';
import { prefsFromSettings, prefsToValues } from '../utils/preference.js';
import { openInNewTab } from '../utils/discoverOpen.js';

const router = useRouter();
const loading = ref(true);
const checking = ref(false);
const saving = ref(false);
const runningId = ref(null);
const rules = ref([]);
const seriesOptions = ref([]);

const checkVisible = ref(false);
const checkSelected = ref([]);

const dialogVisible = ref(false);
const editing = ref(null);
const form = reactive(emptyForm());
const searchPref = reactive(prefsFromSettings());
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

/** 把追更里的剧集信息适配成影视库封面组件所需的形状 */
function posterOf(rule) {
  const mi = rule.mediaItem || {};
  return {
    id: rule.mediaItemId,
    type: 'series',
    title: mi.title || `剧集 #${rule.mediaItemId}`,
    year: mi.year,
    posterUrl: mi.posterUrl,
    seasonCount: mi.seasonCount || 0,
    episodeCount: mi.episodeCount || 0,
    missingEpisodeCount: mi.missingEpisodes || 0,
  };
}
function openLocal(rule) {
  openInNewTab(router, `/media/${rule.mediaItemId}`);
}

/** 连载中判定：与详情页 isOngoing 口径一致（TMDB status / inProduction / 下一集日期） */
function isOngoing(item) {
  const status = String(item?.tmdbStatus || '').toLowerCase();
  if (['returning series', 'in production', 'planned', 'upcoming'].includes(status)) return true;
  return Boolean(item?.inProduction || item?.nextEpisodeAirDate);
}

/** 立即检查弹窗可勾选的剧集：媒体库里所有连载中的剧集（不含已完结） */
const ongoingSeries = computed(() => seriesOptions.value.filter((item) => isOngoing(item)));

async function load() {
  loading.value = true;
  try {
    const [ruleData, media] = await Promise.all([
      api.follow.rules({ pageSize: 100 }),
      api.media.list({ type: 'series', pageSize: 200, sort: 'title' }),
    ]);
    rules.value = ruleData.items;
    // 新建追更只列连载中的剧集；已在追更的剧集始终保留（避免编辑时下拉丢当前值）
    const trackedIds = new Set(ruleData.items.map((rule) => rule.mediaItemId));
    seriesOptions.value = media.items.filter((item) => isOngoing(item) || trackedIds.has(item.id));
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

function openCheck() {
  checkSelected.value = ongoingSeries.value.map((item) => item.id);
  checkVisible.value = true;
}

function toggleAllCheck(checked) {
  checkSelected.value = checked ? ongoingSeries.value.map((item) => item.id) : [];
}

async function confirmCheck() {
  if (!checkSelected.value.length) return;
  checking.value = true;
  try {
    await api.follow.check(checkSelected.value.slice());
    ElMessage.success(`已为 ${checkSelected.value.length} 部剧集入队检查，可在任务中心查看`);
    checkVisible.value = false;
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
    await api.settings.update(prefsToValues(searchPref));
    const payload = {
      keyword: form.keyword || null,
    };
    if (editing.value) payload.enabled = form.enabled;
    if (editing.value) {
      await api.follow.updateRule(editing.value.id, payload);
      ElMessage.success('追更已更新');
    } else {
      await api.follow.createRule({ ...payload, mediaItemId: form.mediaItemId });
      ElMessage.success('追更已创建');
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
    await ElMessageBox.confirm(`确定取消「${rule.mediaItem?.title || rule.mediaItemId}」的追更吗？`, '取消追更', {
      type: 'warning',
    });
    await api.follow.deleteRule(rule.id);
    ElMessage.success('追更已删除');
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

async function loadPrefs() {
  try {
    const settings = await api.settings.list();
    Object.assign(searchPref, prefsFromSettings(settings));
  } catch { /* 偏好读取失败时用默认值 */ }
}

onMounted(() => {
  load();
  loadPrefs();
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
  font-size: 16px;
  font-weight: 600;
  flex-wrap: wrap;
}
.rule-sub {
  font-size: 14px;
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
  font-size: 15px;
  font-weight: 600;
}
.candidate-meta {
  font-size: 14px;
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
  font-size: 14px;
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
/* 追更剧集封面墙：与影视库同款 6 列海报 */
.follow-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 1100px) { .follow-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 900px) { .follow-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .follow-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 560px) { .follow-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.follow-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.follow-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 14px;
}
.follow-status .el-tag {
  height: 20px;
  font-size: 14px;
}
.follow-meta {
  font-size: 14px;
  color: var(--ph-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.follow-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.follow-actions .el-button {
  margin: 0;
  padding: 5px 8px;
  font-size: 14px;
}
.check-select-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ph-border);
}
.check-list {
  max-height: 46vh;
  overflow-y: auto;
}
.check-group {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.check-item {
  width: 100%;
  margin: 0;
  padding: 7px 0;
  border-bottom: 1px solid var(--ph-border);
}
.check-title {
  font-size: 14.5px;
}
.check-year {
  color: var(--ph-text-3);
}
</style>
