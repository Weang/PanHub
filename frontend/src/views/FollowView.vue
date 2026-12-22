<template>
  <div>
    <PageHeader title="自动追更" description="为连载中的剧集开启追更：定时检查已播出的缺失集，搜索并转存合适资源，再重新同步媒体库确认入库。">
      <template #actions>
        <span v-if="autoSyncing" class="ph-muted" style="font-size: 14.5px">自动同步中…</span>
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
        <template v-else-if="rules.length || pendingRules.length">
          <div class="follow-grid">
            <div v-for="pending in pendingRules" :key="pending.id" class="follow-card">
              <MediaPoster :item="posterOfPending(pending)" hide-sub @click="openPendingDetail(pending)" />
              <div class="follow-status">
                <el-tag type="warning" size="small" effect="dark">待同步</el-tag>
                <span class="ph-muted">{{ pending.movedFiles ? '文件已整理' : '入库处理中' }}</span>
              </div>
              <div class="follow-meta">
                媒体库同步后自动开始追更 · {{ fromNow(pending.createdAt) }}
              </div>
              <div class="follow-actions">
                <el-button size="small" @click="openPendingDetail(pending)">详情</el-button>
                <el-button
                  size="small"
                  type="danger"
                  plain
                  :loading="cancellingPending === pending.runId"
                  @click="cancelPending(pending)"
                >取消追更</el-button>
              </div>
            </div>
            <div v-for="rule in rules" :key="rule.id" class="follow-card">
              <MediaPoster :item="posterOf(rule)" hide-sub @click="openLocal(rule)" />
              <div class="follow-status">
                <el-tag :type="rule.enabled ? 'success' : 'info'" size="small" effect="dark">
                  {{ rule.enabled ? '已启用' : '已停用' }}
                </el-tag>
                <span class="ph-muted">缺 {{ rule.mediaItem?.missingEpisodes || 0 }} 集</span>
              </div>
              <div class="follow-meta">
                上次检查：{{ rule.lastCheckedAt ? fromNow(rule.lastCheckedAt) : '从未' }}
              </div>
              <div class="follow-actions">
                <el-button size="small" type="primary" plain :loading="runningId === rule.id" @click="runRule(rule)">立即检查</el-button>
                <el-button size="small" type="danger" plain @click="removeRule(rule)">取消追更</el-button>
              </div>
            </div>
          </div>
          <div class="list-foot">
            <el-button v-if="rulesHasMore" size="small" :loading="rulesLoadingMore" @click="loadRules({ append: true })">
              加载更多追更（{{ rules.length }}/{{ rulesTotal }}）
            </el-button>
            <span v-else class="ph-muted">已显示全部 {{ rulesTotal }} 条追更</span>
            <span v-if="rulesError" class="ph-muted">{{ rulesError }} · <el-button link size="small" @click="loadRules()">重试</el-button></span>
          </div>
        </template>
        <div v-else-if="rulesError" class="ph-muted" style="padding: 16px 0">
          {{ rulesError }} <el-button link type="primary" @click="loadRules()">重试</el-button>
        </div>
        <EmptyState
          v-else
          :icon="List"
          title="还没有追更"
          description="点击右上角「新建追更」，为一部连载中的剧集开启自动追更。"
        />
      </div>
    </section>

    <el-dialog v-model="dialogVisible" width="min(760px, 94vw)" class="follow-dialog">
      <template #header>
        <div class="dialog-heading">
          <div class="dialog-title">{{ editing ? '编辑追更' : '新建追更' }}</div>
          <div class="dialog-desc">
            {{ editing ? '可调整该剧的追更开关与搜索关键词。' : '选择要自动追更的连载剧集，创建后会定时检查并补齐已播出的缺失集。' }}
          </div>
        </div>
      </template>

      <el-form :model="form" label-position="top" class="follow-form" @submit.prevent>
        <el-form-item label="剧集" required class="series-form-item">
          <div class="series-field">
            <el-input
              v-model="searchInput"
              size="large"
              clearable
              :disabled="Boolean(editing)"
              placeholder="搜索剧名或年份"
              @input="onSearchInput"
              @clear="onSearchInput('')"
            >
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>

            <div v-if="!editing" class="picker-bar">
              <el-checkbox
                :model-value="pickerSelection.all"
                :indeterminate="pickerSelection.indeterminate"
                :disabled="!pickerSeries.length"
                @change="toggleAllSeries"
              >全选当前结果</el-checkbox>
            </div>

            <div v-if="seriesLoading" class="picker-state">搜索中…</div>
            <div v-else-if="seriesError" class="picker-state error">
              {{ seriesError }} <el-button link type="primary" @click="loadSeries()">重试</el-button>
            </div>
            <template v-else>
              <div v-if="pickerSeries.length" class="series-picker">
                <div
                  v-for="item in pickerSeries"
                  :key="item.id"
                  class="series-pick"
                  :class="{ selected: form.mediaItemIds.includes(item.id), locked: Boolean(editing) }"
                  role="checkbox"
                  :aria-checked="form.mediaItemIds.includes(item.id)"
                  :tabindex="editing ? -1 : 0"
                  @click="togglePick(item)"
                  @keydown.space.prevent="togglePick(item)"
                  @keydown.enter.prevent="togglePick(item)"
                >
                  <div class="series-pick-cover">
                    <img
                      v-if="item.posterUrl && !item.posterFailed"
                      :src="item.posterUrl"
                      :alt="item.title"
                      loading="lazy"
                      @error="item.posterFailed = true"
                    />
                    <div v-else class="series-pick-fallback">{{ item.title.slice(0, 4) }}</div>
                    <span class="series-pick-check" :class="{ on: form.mediaItemIds.includes(item.id) }">
                      <el-icon v-if="form.mediaItemIds.includes(item.id)"><Check /></el-icon>
                    </span>
                  </div>
                  <div class="series-pick-info">
                    <div class="series-pick-name" :title="item.title">{{ item.title }}</div>
                    <div class="series-pick-year">{{ item.year || '年份未知' }}</div>
                  </div>
                </div>
              </div>
              <div v-if="!pickerSeries.length" class="picker-state">
                {{ editing ? '当前剧集' : (seriesQuery ? '没有匹配的连载剧集，换个剧名或年份试试' : '没有可追更的连载剧集') }}
              </div>
              <div class="list-foot">
                <el-button
                  v-if="seriesHasMore && !editing"
                  size="small"
                  :loading="seriesLoadingMore"
                  @click="loadSeries({ append: true })"
                >加载更多剧集（已加载 {{ seriesOptions.length }}/{{ seriesTotal }} 条匹配）</el-button>
                <span v-else-if="seriesOptions.length && !editing" class="ph-muted">
                  {{ seriesQuery ? '已加载全部匹配剧集' : '已加载全部剧集' }}
                </span>
              </div>
            </template>
          </div>
        </el-form-item>

        <div v-if="editing" class="option-panel">
          <div class="option-row">
            <div class="option-text">
              <div class="option-title">启用</div>
              <div class="option-desc">关闭后仍保留规则，但定时任务不会检查该剧</div>
            </div>
            <el-switch v-model="form.enabled" />
          </div>
          <div class="option-field">
            <div class="option-title">搜索关键词</div>
            <el-input v-model="form.keyword" placeholder="留空则自动使用剧名" maxlength="200" />
          </div>
        </div>

        <div v-else class="option-panel">
          <div class="option-row">
            <div class="option-text">
              <div class="option-title">立即检查</div>
              <div class="option-desc">创建后立即入队检查所选剧集的缺失集</div>
            </div>
            <el-switch v-model="form.checkNow" />
          </div>
        </div>

        <div class="pref-block">
          <div class="block-label">搜寻偏好</div>
          <div class="pref-panel">
            <SearchPreference v-model="searchPref" />
            <div class="pref-hint">勾选的画质偏好会记住，新建追更时自动采用。</div>
          </div>
        </div>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!form.mediaItemIds.length" @click="saveRule">
          {{ editing ? '保存' : `创建追更（${form.mediaItemIds.length}）` }}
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
  Check,
  Clock,
  List,
  Plus,
  Search,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaPoster from '../components/MediaPoster.vue';
import SearchPreference from '../components/SearchPreference.vue';
import { api } from '../api/index.js';
import { onServerEvent } from '../stores/app.js';
import { useAutoSync } from '../composables/useAutoSync.js';
import { fromNow } from '../utils/format.js';
import { prefsFromSettings, prefsToValues } from '../utils/preference.js';
import { openInNewTab } from '../utils/discoverOpen.js';
import {
  buildSeriesListParams,
  filterPickerSeries,
  mergeById,
  selectionState,
} from '../utils/followPicker.js';

const router = useRouter();
const RULES_PAGE_SIZE = 50;
const SERIES_PAGE_SIZE = 200;

const loading = ref(true);
const saving = ref(false);
const runningId = ref(null);
const rules = ref([]);
const pendingRules = ref([]);
const cancellingPending = ref(null);
const rulesPage = ref(0);
const rulesTotal = ref(0);
const rulesLoadingMore = ref(false);
const rulesError = ref('');
const seriesOptions = ref([]);
const seriesPage = ref(0);
const seriesTotal = ref(0);
const seriesLoading = ref(false);
const seriesLoadingMore = ref(false);
const seriesError = ref('');
const seriesQuery = ref('');
const searchInput = ref('');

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
    mediaItemIds: [],
    keyword: '',
    enabled: true,
    checkNow: false,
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
    overview: mi.overview || '',
    genres: Array.isArray(mi.genres) ? mi.genres : [],
    missingEpisodeCount: mi.missingEpisodes || 0,
    pendingEpisodeCount: mi.pendingEpisodes || 0,
  };
}
function openLocal(rule) {
  openInNewTab(router, `/media/${rule.mediaItemId}`);
}

/** 待同步追更条目：还没有本地条目，详情走 TMDB 路由 */
function posterOfPending(pending) {
  return {
    id: pending.id,
    type: 'series',
    title: pending.title,
    year: pending.year,
    posterUrl: pending.posterUrl,
    overview: pending.overview || '',
    genres: Array.isArray(pending.genres) ? pending.genres : [],
  };
}
function openPendingDetail(pending) {
  openInNewTab(router, `/media/tmdb/series/${pending.tmdbId}`);
}
async function cancelPending(pending) {
  if (cancellingPending.value !== null) return;
  try {
    await ElMessageBox.confirm(`取消「${pending.title}」的追更？入库任务会继续执行。`, '取消待同步追更', {
      type: 'warning',
      confirmButtonText: '取消追更',
      cancelButtonText: '保留',
    });
  } catch {
    return;
  }
  cancellingPending.value = pending.runId;
  try {
    await api.follow.cancelPending(pending.runId);
    await loadPending();
    ElMessage.success('已取消该追更意向');
  } catch (error) {
    ElMessage.error(error?.message || '取消失败');
  } finally {
    cancellingPending.value = null;
  }
}

async function loadPending() {
  try {
    const data = await api.follow.pending();
    pendingRules.value = Array.isArray(data?.items) ? data.items : [];
  } catch {
    pendingRules.value = [];
  }
}

/** 新建：连载中且未追更；编辑：始终保留当前剧集 */
const pickerSeries = computed(() => filterPickerSeries(seriesOptions.value, {
  editingMediaItemId: editing.value?.mediaItemId ?? null,
  trackedIds: rules.value.map((rule) => rule.mediaItemId),
}));
const pickerSelection = computed(() => selectionState(pickerSeries.value, form.mediaItemIds));
const rulesHasMore = computed(() => rules.value.length < rulesTotal.value);
const seriesHasMore = computed(() => seriesOptions.value.length < seriesTotal.value);

async function loadRules({ append = false, merge = false } = {}) {
  const targetPage = append ? rulesPage.value + 1 : 1;
  if (append) rulesLoadingMore.value = true;
  rulesError.value = '';
  try {
    const data = await api.follow.rules({ page: targetPage, pageSize: RULES_PAGE_SIZE });
    rules.value = append || merge ? mergeById(rules.value, data.items) : data.items.slice();
    // merge 时仍保留已加载的后续页，避免「加载更多」重复拉取同一页
    rulesPage.value = Math.max(targetPage, Math.ceil(rules.value.length / RULES_PAGE_SIZE));
    rulesTotal.value = Number(data.total) || 0;
    return true;
  } catch (error) {
    rulesError.value = error?.message || '追更列表加载失败';
    return false;
  } finally {
    rulesLoadingMore.value = false;
  }
}

let seriesRequestId = 0;
async function loadSeries({ append = false, merge = false } = {}) {
  const requestId = ++seriesRequestId;
  const targetPage = append ? seriesPage.value + 1 : 1;
  if (append) seriesLoadingMore.value = true;
  else seriesLoading.value = true;
  seriesError.value = '';
  try {
    // 剧名/年份交给后端全库检索，分页只决定本次取哪一页，不再只搜已加载的 200 条
    const data = await api.media.list(buildSeriesListParams(seriesQuery.value, targetPage, SERIES_PAGE_SIZE));
    if (requestId !== seriesRequestId) return false;
    seriesOptions.value = append || merge ? mergeById(seriesOptions.value, data.items) : data.items.slice();
    seriesPage.value = Math.max(targetPage, Math.ceil(seriesOptions.value.length / SERIES_PAGE_SIZE));
    seriesTotal.value = Number(data.total) || 0;
    return true;
  } catch (error) {
    if (requestId !== seriesRequestId) return false;
    seriesError.value = error?.message || '剧集列表加载失败';
    if (!append && !merge) seriesOptions.value = [];
    return false;
  } finally {
    if (requestId === seriesRequestId) {
      seriesLoading.value = false;
      seriesLoadingMore.value = false;
    }
  }
}

async function load({ refresh = false, silent = false } = {}) {
  // 静默刷新（点击按钮后、SSE 推送、自动同步完成）不切换整页 loading，
  // 避免列表短暂被「加载中」替换造成页面闪烁
  if (!silent) loading.value = true;
  try {
    const [rulesOk, seriesOk] = await Promise.all([
      loadRules({ merge: refresh }),
      loadSeries({ merge: refresh }),
    ]);
    await loadPending();
    if (!refresh && !silent && (!rulesOk || !seriesOk)) {
      ElMessage.error([!rulesOk && rulesError.value, !seriesOk && seriesError.value].filter(Boolean).join('；'));
    }
  } finally {
    if (!silent) loading.value = false;
  }
}

// 进入页面自动同步；完成后刷新规则与剧集列表（保留已加载分页）
const { trigger: triggerAutoSync, syncing: autoSyncing } = useAutoSync(() => load({ refresh: true, silent: true }));

let searchTimer = null;
function onSearchInput(value) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const next = String(value ?? '').trim();
    if (next === seriesQuery.value) return;
    seriesQuery.value = next;
    loadSeries();
  }, 300);
}

function toggleSeries(id, checked) {
  const ids = new Set(form.mediaItemIds);
  if (checked) ids.add(id);
  else ids.delete(id);
  form.mediaItemIds = [...ids];
}

function togglePick(item) {
  if (editing.value) return;
  toggleSeries(item.id, !form.mediaItemIds.includes(item.id));
}

function toggleAllSeries(checked) {
  const ids = new Set(form.mediaItemIds);
  for (const item of pickerSeries.value) {
    if (checked) ids.add(item.id);
    else ids.delete(item.id);
  }
  form.mediaItemIds = [...ids];
}

async function openCreate() {
  editing.value = null;
  Object.assign(form, emptyForm());
  searchInput.value = '';
  seriesQuery.value = '';
  dialogVisible.value = true;
  // 全量剧集重新取第一页，避免沿用旧的选择结果
  if (await loadSeries()) form.mediaItemIds = pickerSeries.value.map((item) => item.id);
}

async function openEdit(rule) {
  editing.value = rule;
  searchInput.value = '';
  seriesQuery.value = '';
  Object.assign(form, {
    mediaItemIds: [rule.mediaItemId],
    keyword: rule.keyword || '',
    enabled: rule.enabled,
    checkNow: false,
  });
  dialogVisible.value = true;
  // 当前剧集可能不在已加载页里，按 ID 补拉详情，保证编辑态始终能看到它
  if (!seriesOptions.value.some((item) => item.id === rule.mediaItemId)) {
    try {
      const detail = await api.media.detail(rule.mediaItemId);
      if (detail?.item) seriesOptions.value = mergeById(seriesOptions.value, [detail.item]);
    } catch { /* 补拉失败不阻塞编辑，仍可保存关键词/启用状态 */ }
  }
}

async function saveRule() {
  if (!form.mediaItemIds.length) {
    ElMessage.warning('请选择至少一部剧集');
    return;
  }
  saving.value = true;
  try {
    await api.settings.update(prefsToValues(searchPref));
    if (editing.value) {
      await api.follow.updateRule(editing.value.id, {
        keyword: form.keyword || null,
        enabled: form.enabled,
      });
      if (form.checkNow) await api.follow.check([editing.value.mediaItemId]);
      ElMessage.success(form.checkNow ? '追更已更新，已入队检查' : '追更已更新');
    } else {
      // 多选：逐部创建，已是追更中的剧集由后端抛冲突，跳过并汇总提示
      let created = 0;
      const skipped = [];
      for (const mediaItemId of form.mediaItemIds) {
        try {
          await api.follow.createRule({ mediaItemId });
          created += 1;
        } catch (error) {
          skipped.push(error.message || '创建失败');
        }
      }
      if (!created) throw new Error(skipped[0] || '没有可创建的追更');
      if (form.checkNow) await api.follow.check(form.mediaItemIds.slice());
      ElMessage.success(
        `已创建 ${created} 条追更${skipped.length ? `，跳过 ${skipped.length} 部（已在追更中）` : ''}${form.checkNow ? '，已入队检查' : ''}`,
      );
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
    await load({ refresh: true, silent: true });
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
    // 实时刷新保留已加载的分页和搜索条件，不把用户正在浏览的位置重置掉
    load({ refresh: true, silent: true });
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
  triggerAutoSync();
  unsubscribe = onServerEvent((type) => {
    if (type === 'task.updated' || type === 'library.synced') scheduleRefresh();
  });
});

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
  if (timer) clearTimeout(timer);
  if (searchTimer) clearTimeout(searchTimer);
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
/* 新建追更：多选剧集封面卡片 */
.follow-dialog .el-dialog__body,
.follow-form {
  display: block;
}
:deep(.follow-dialog .el-dialog__body) {
  padding-top: 4px;
}
.dialog-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 24px;
}
.dialog-title {
  font-size: 18px;
  font-weight: 650;
  line-height: 1.4;
  color: var(--ph-text);
}
.dialog-desc {
  font-size: 14px;
  line-height: 1.5;
  color: var(--ph-text-3);
}
.follow-form :deep(.el-form-item) {
  margin-bottom: 16px;
}
.follow-form :deep(.el-form-item__label) {
  margin-bottom: 6px;
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ph-text-2);
}
.follow-form :deep(.el-form-item__content) {
  display: block;
}
.series-field {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.picker-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  min-height: 28px;
}
.picker-state {
  padding: 18px 0;
  text-align: center;
  font-size: 14px;
  color: var(--ph-text-3);
}
.picker-state.error {
  color: var(--ph-danger, #e5484d);
}
.series-picker {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
  gap: 12px;
  width: 100%;
  max-height: 336px;
  overflow-y: auto;
  padding: 2px 4px 4px 2px;
}
.series-pick {
  position: relative;
  display: flex;
  flex-direction: column;
  border: 2px solid var(--ph-border);
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  background: var(--ph-panel);
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}
.series-pick:hover {
  transform: translateY(-2px);
  border-color: var(--ph-border-strong);
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.08);
}
.series-pick:focus-visible {
  border-color: var(--ph-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ph-accent) 22%, transparent);
}
.series-pick.selected {
  border-color: var(--ph-accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ph-accent) 35%, transparent);
}
.series-pick.locked {
  cursor: default;
}
.series-pick.locked:hover {
  transform: none;
  box-shadow: none;
  border-color: var(--ph-accent);
}
.series-pick-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  background: linear-gradient(135deg, var(--ph-panel-3), var(--ph-panel-2));
  overflow: hidden;
}
.series-pick-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.series-pick-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 10px;
  text-align: center;
  font-size: 15px;
  font-weight: 650;
  color: var(--ph-text-2);
  line-height: 1.35;
}
.series-pick-check {
  position: absolute;
  top: 7px;
  left: 7px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  border: 1.5px solid rgba(255, 255, 255, 0.92);
  background: rgba(20, 22, 30, 0.42);
  color: #fff;
  font-size: 13px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
  transition: background 0.15s ease, border-color 0.15s ease;
}
.series-pick-check.on {
  border-color: var(--ph-accent);
  background: var(--ph-accent);
}
.series-pick-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 9px 9px;
  min-width: 0;
}
.series-pick-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--ph-text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.series-pick-year {
  font-size: 12.5px;
  line-height: 1.3;
  color: var(--ph-text-3);
}
.list-foot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 2px 0 0;
  font-size: 14px;
}
.list-foot:empty {
  display: none;
}
.option-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel-2);
}
.option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.option-text {
  min-width: 0;
}
.option-title {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ph-text);
}
.option-desc {
  margin-top: 2px;
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--ph-text-3);
}
.option-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pref-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.block-label {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ph-text-2);
}
.pref-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel-2);
}
.pref-panel :deep(.pref-row) {
  gap: 10px 18px;
}
.pref-hint {
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--ph-text-3);
}
@media (max-width: 640px) {
  .series-picker { grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); }
}
</style>
