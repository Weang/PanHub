<template>
  <div>
    <PageHeader title="网盘管理" description="各网盘账号状态与转存记录。当前只有夸克支持真实转存。">
      <template #actions>
        <el-button size="small" :loading="refreshingAll" :icon="Refresh" @click="refreshAllAccounts">全部重新检测</el-button>
        <el-button size="small" type="primary" :icon="Plus" @click="openAddAccount">添加网盘账号</el-button>
      </template>
    </PageHeader>

    <section class="ph-card" style="margin-bottom: 14px">
      <div class="ph-card-head">
        <span class="ph-card-title"><el-icon><Cloudy /></el-icon> 网盘账号</span>
        <span class="ph-muted" style="font-size: 11.5px">
          共 {{ accounts.length }} 个账号 · 同一网盘可添加多个
        </span>
      </div>
      <div class="ph-card-body">
        <div v-if="!accounts.length" class="empty-accounts">
          <el-icon :size="26"><Cloudy /></el-icon>
          <div>
            <b>还没有添加网盘账号</b>
            <p>点击右上角「添加网盘账号」，先选择网盘类型，再填凭据与转存路径。当前只有夸克支持真实转存。</p>
          </div>
          <el-button type="primary" @click="openAddAccount">添加第一个账号</el-button>
        </div>

        <div v-else class="account-list">
          <div v-for="item in accounts" :key="item.id" class="account-card">
            <div class="account-top">
              <div class="account-avatar">{{ (item.nickname || item.name || '?').slice(0, 1) }}</div>
              <div class="account-info">
                <div class="account-name">
                  {{ item.nickname || item.name }}
                  <span class="ph-chip">{{ providerLabel(item.provider) }}</span>
                  <span v-if="item.isDefault" class="ph-chip accent">默认</span>
                </div>
                <div class="account-sub">
                  <span class="ph-dot" :class="item.status" />
                  {{ statusText(item.status) }}
                  <template v-if="item.quotaTotal">
                    · {{ formatBytes(item.quotaUsed || 0) }} / {{ formatBytes(item.quotaTotal) }}
                  </template>
                </div>
              </div>
              <div class="account-actions">
                <el-button v-if="canBrowseAccount(item.provider)" size="small" text type="primary" :icon="FolderOpened" @click="openBrowser(item)">浏览文件</el-button>
                <el-button v-if="!item.isDefault" size="small" text @click="makeDefault(item)">设为默认</el-button>
                <el-button size="small" text :loading="refreshingId === item.id" @click="refreshOne(item)">检测</el-button>
                <el-button size="small" text @click="openEditAccount(item)">编辑</el-button>
                <el-button size="small" text type="danger" @click="removeAccount(item)">删除</el-button>
              </div>
            </div>

            <div class="account-paths">
              <div class="path-item">
                <span class="path-label">电影路径</span>
                <code>{{ item.moviePath || defaultPath }}</code>
              </div>
              <div class="path-item">
                <span class="path-label">剧集路径</span>
                <code>{{ item.tvPath || defaultPath }}</code>
              </div>
            </div>

            <div v-if="item.statusMessage" class="account-warn">{{ item.statusMessage }}</div>
          </div>
        </div>
      </div>
    </section>

    <el-dialog v-model="addDialog" :title="addStep === 1 ? '添加网盘账号 · 选择网盘' : `添加网盘账号 · ${selectedProvider.label}`" width="min(560px, 94vw)">
      <!-- 第一步：选网盘类型 -->
      <div v-if="addStep === 1" class="provider-pick">
        <div
          v-for="item in providers"
          :key="item.value"
          class="pick-card"
          :class="{ disabled: !item.capabilities.transfer }"
          @click="pickProvider(item)"
        >
          <div class="pick-main">
            <span
              class="pick-icon"
              :style="{ color: providerIcon(item.value).color, background: providerIcon(item.value).bg }"
            >{{ providerIcon(item.value).mark }}</span>
            <span class="pick-name">{{ item.label }}</span>
          </div>
          <div class="pick-desc">{{ item.description }}</div>
        </div>
      </div>

      <!-- 第二步：先填 Cookie 并链接，再从网盘选择/新建转存目录 -->
      <div v-else class="account-form">
        <div class="form-item">
          <div class="form-label">账号备注</div>
          <el-input v-model="form.name" :placeholder="`例如：主账号 / 小号（留空自动使用账号昵称）`" />
        </div>
        <div class="form-item">
          <div class="form-label">{{ selectedProvider.credentialLabel || 'Cookie' }}</div>
          <el-input
            v-model="form.credential"
            type="textarea"
            :rows="3"
            :placeholder="selectedProvider.credentialHint || '粘贴完整 Cookie'"
            @input="onCredentialChange"
          />
          <div class="form-hint">凭据使用本地密钥加密存储，日志中不会出现原文。</div>
          <div class="qr-entry">
            <el-button size="small" :icon="Camera" @click="openQrLogin">扫码登录（{{ selectedProvider.label }}）</el-button>
            <span class="form-hint">不想手动粘贴凭据？用对应 App 扫码自动获取登录凭据。</span>
          </div>
        </div>

        <div class="link-row">
          <el-button
            type="primary"
            plain
            :loading="connecting"
            :disabled="!form.credential.trim() || !selectedProvider.capabilities?.listDir"
            @click="connectAccount"
          >
            <el-icon><Link /></el-icon>
            <span>链接</span>
          </el-button>
          <span v-if="connect.linked" class="link-ok">
            <el-icon><CircleCheck /></el-icon>
            已连接：{{ connect.account.nickname || selectedProvider.label }}
            <template v-if="connect.account.quotaTotal">
              · {{ formatBytes(connect.account.quotaUsed || 0) }} / {{ formatBytes(connect.account.quotaTotal) }}
            </template>
          </span>
          <span v-else class="form-hint">
            填入 Cookie 后点「链接」验证登录态并读取网盘目录；也可直接在下方手填路径。
          </span>
        </div>

        <div class="form-row">
          <div class="form-item">
            <div class="form-label">
              电影转存路径
              <el-button v-if="form.moviePath" link size="small" @click="form.moviePath = ''">清空</el-button>
            </div>
            <el-input v-model="form.moviePath" placeholder="/PanHub/电影">
              <template #append>
                <el-button :icon="Folder" :disabled="!canBrowse" @click="openPicker('moviePath')">选择</el-button>
              </template>
            </el-input>
          </div>
          <div class="form-item">
            <div class="form-label">
              剧集转存路径
              <el-button v-if="form.tvPath" link size="small" @click="form.tvPath = ''">清空</el-button>
            </div>
            <el-input v-model="form.tvPath" placeholder="/PanHub/剧集">
              <template #append>
                <el-button :icon="Folder" :disabled="!canBrowse" @click="openPicker('tvPath')">选择</el-button>
              </template>
            </el-input>
          </div>
        </div>
        <div class="form-hint">
          可直接输入路径，或点右侧「选择」浏览网盘文件夹（支持新建）。留空则使用全局默认目录 {{ defaultPath }}；路径不存在会在转存时自动创建。
        </div>
        <div v-if="!selectedProvider.capabilities.transfer" class="credential-warn">
          <el-icon><Warning /></el-icon>
          <span>{{ selectedProvider.label }} 的文件接口尚未接入：保存后只能管理凭据，浏览与转存会明确报错。</span>
        </div>
      </div>

      <template #footer>
        <el-button v-if="addStep === 2" @click="addStep = 1">上一步</el-button>
        <el-button @click="addDialog = false">取消</el-button>
        <el-button v-if="addStep === 2" type="primary" :loading="savingAccount" @click="saveAccount">保存</el-button>
      </template>
    </el-dialog>

    <!-- 转存路径目录选择器：浏览已有文件夹 / 新建，选中后回填输入框 -->
    <el-dialog v-model="pickerVisible" :title="`选择${pickerTarget === 'moviePath' ? '电影' : '剧集'}转存目录`" width="min(560px, 94vw)" append-to-body>
      <div v-if="!connect.linked" class="picker-unlinked">
        <el-icon :size="24"><Link /></el-icon>
        <p>请先在添加账号弹窗中填写 Cookie 并点「链接」，再选择目录。</p>
      </div>
      <template v-else>
        <div class="picker-head">
          <span class="picker-title">浏览文件夹并新建一个作为转存目录</span>
          <span class="ph-spacer" />
          <el-input
            v-model="connect.newFolderName"
            size="small"
            placeholder="新建文件夹名称"
            style="width: 150px"
            @keyup.enter="createFolder"
          />
          <el-button size="small" :loading="connect.creating" @click="createFolder">新建</el-button>
        </div>
        <div class="picker-crumb">
          <button type="button" class="crumb" @click="goToCrumb(-1)">根目录</button>
          <template v-for="(node, index) in connect.crumbs" :key="node.fid">
            <span class="sep">/</span>
            <button type="button" class="crumb" @click="goToCrumb(index)">{{ node.name }}</button>
          </template>
        </div>
        <div v-if="connect.loadingDir" class="ph-muted picker-empty">加载中…</div>
        <div v-else-if="!connect.items.length" class="ph-muted picker-empty">该目录下没有子文件夹，可新建一个，或直接用当前目录。</div>
        <div v-else class="picker-list">
          <div v-for="item in connect.items" :key="item.fid" class="picker-item">
            <button type="button" class="dir-name" @click="enterDir(item)">
              <el-icon><Folder /></el-icon>
              <span>{{ item.name }}</span>
            </button>
            <el-button size="small" link type="primary" @click="chooseFolder(item.name)">选此文件夹</el-button>
          </div>
        </div>
        <div class="picker-current">
          <span>当前目录：<code>{{ currentPickerPath }}</code></span>
        </div>
      </template>
      <template #footer>
        <el-button @click="pickerVisible = false">取消</el-button>
        <el-button type="primary" :disabled="!connect.linked" @click="setPath(pickerTarget)">选为当前目录</el-button>
      </template>
    </el-dialog>

    <!-- 各网盘扫码登录：App 扫码 → 轮询确认 → 自动获取凭据 -->
    <el-dialog v-model="qrVisible" :title="`${providerLabel(qrProvider)}扫码登录`" width="min(440px, 94vw)" append-to-body @closed="stopQrPolling">
      <div class="qr-body">
        <div v-if="qrProvider === '115'" class="form-item" style="margin-bottom: 12px">
          <div class="form-label">二维码类型</div>
          <el-select v-model="qrApp" size="small" style="width: 100%">
            <el-option v-for="item in qrApps" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
          <div class="form-hint">小程序类型长期有效且不会挤掉浏览器登录；网页端容易失效。</div>
        </div>
        <div v-if="qrLoading" class="ph-muted" style="padding: 20px 0; text-align: center">正在获取二维码…</div>
        <template v-else-if="qrToken || qrSession">
          <div class="qr-image-wrap">
            <img
              :src="qrProvider === 'quark' || qrProvider === 'uc' ? api.cloud.qrImageUrl(qrToken) : api.cloud.qrLoginImageUrl(qrSession)"
              :alt="`${providerLabel(qrProvider)}登录二维码`"
            />
            <div v-if="qrExpired" class="qr-expired">
              <p>二维码已过期</p>
              <el-button size="small" type="primary" @click="startQrLogin">刷新二维码</el-button>
            </div>
          </div>
          <div class="qr-status">
            <el-icon><Camera /></el-icon>
            {{ qrStatusText }}
          </div>
          <div class="ph-muted" style="font-size: 12px; line-height: 1.6; margin-top: 6px">
            请用<strong>{{ providerLabel(qrProvider) }} App</strong> 扫码并在手机上确认登录；成功后会自动创建账号并刷新列表。
          </div>
        </template>
        <EmptyState v-else title="二维码获取失败" description="请稍后重试，或改用手动填写凭据的方式。" />
      </div>
      <template #footer>
        <el-button @click="qrVisible = false">取消</el-button>
        <el-button size="small" @click="startQrLogin">刷新二维码</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editDialog" title="编辑网盘账号" width="min(520px, 92vw)">
      <div class="account-form">
        <div class="form-item">
          <div class="form-label">账号备注</div>
          <el-input v-model="editForm.name" placeholder="用于区分多个账号" />
        </div>
        <div class="form-row">
          <div class="form-item">
            <div class="form-label">电影转存路径</div>
            <el-input v-model="editForm.moviePath" placeholder="/PanHub/电影">
              <template #append>
                <el-button :icon="Folder" :disabled="!canEditBrowse" @click="openPicker('moviePath', 'edit')">选择</el-button>
              </template>
            </el-input>
          </div>
          <div class="form-item">
            <div class="form-label">剧集转存路径</div>
            <el-input v-model="editForm.tvPath" placeholder="/PanHub/剧集">
              <template #append>
                <el-button :icon="Folder" :disabled="!canEditBrowse" @click="openPicker('tvPath', 'edit')">选择</el-button>
              </template>
            </el-input>
          </div>
        </div>
        <div class="form-hint">点「选择」浏览该账号网盘目录，可选已有文件夹或新建；也可直接输入路径。</div>
        <div class="form-item">
          <div class="form-label">更新 Cookie（留空表示不修改）</div>
          <el-input v-model="editForm.credential" type="textarea" :rows="3" placeholder="只在需要轮换凭据时填写" />
        </div>
      </div>
      <template #footer>
        <el-button @click="editDialog = false">取消</el-button>
        <el-button type="primary" :loading="savingAccount" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>

    <section class="ph-card pad" style="margin-bottom: 14px">
      <div class="ph-card-title" style="margin-bottom: 10px">转存任务</div>
      <div class="mini-grid">
        <div><b>{{ transferStats.total }}</b><span>累计</span></div>
        <div><b>{{ transferStats.completed }}</b><span>成功</span></div>
        <div><b class="danger-text">{{ transferStats.failed }}</b><span>失败</span></div>
        <div><b>{{ transferStats.active }}</b><span>进行中</span></div>
      </div>
      <div class="ph-muted" style="font-size: 11.5px; margin-top: 10px">
        已转存 {{ formatBytes(transferStats.totalBytes) }}
      </div>
    </section>

    <div class="ph-card">
        <div class="ph-card-head">
          <span class="ph-card-title"><el-icon><Tickets /></el-icon> 转存记录</span>
          <div class="ph-row" style="gap: 8px">
            <el-select v-model="statusFilter" size="small" style="width: 120px" @change="loadTransfers">
              <el-option label="全部状态" value="" />
              <el-option label="已完成" value="completed" />
              <el-option label="失败" value="failed" />
              <el-option label="进行中" value="running" />
              <el-option label="待执行" value="pending" />
            </el-select>
            <el-button size="small" :icon="Refresh" @click="loadTransfers">刷新</el-button>
          </div>
        </div>
        <div class="ph-card-body" style="padding: 0">
          <el-table :data="transfers" style="width: 100%" :empty-text="transfersLoading ? '加载中…' : '还没有转存记录'">
            <el-table-column label="整理后的文件 / 路径" min-width="280">
              <template #default="{ row }">
                <div class="cell-title" @click="openDetail(row)">{{ finalName(row) }}</div>
                <div class="ph-muted cell-sub">{{ finalPath(row) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="网盘" width="140">
              <template #default="{ row }">{{ row.cloudName || row.cloudProviderLabel || '未知' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }">
                <TaskStatusTag :status="row.status" />
              </template>
            </el-table-column>
            <el-table-column label="文件" width="90">
              <template #default="{ row }">
                <span class="ph-mono">{{ row.fileTotal || row.fileCount || 0 }}</span>
              </template>
            </el-table-column>
            <el-table-column label="大小" width="100">
              <template #default="{ row }">{{ row.totalBytes ? formatBytes(row.totalBytes) : '未知' }}</template>
            </el-table-column>
            <el-table-column label="时间" width="150">
              <template #default="{ row }">{{ row.finishedAt ? fromNow(row.finishedAt) : fromNow(row.createdAt) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="150" align="right">
              <template #default="{ row }">
                <el-button size="small" link @click="openDetail(row)">详情</el-button>
                <el-button v-if="row.status === 'failed'" size="small" link type="primary" @click="retry(row)">重试</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
    </div>

    <el-drawer v-model="detailVisible" title="转存详情" size="520px">
      <div v-if="detail">
        <div class="ph-row" style="gap: 8px; flex-wrap: wrap">
          <TaskStatusTag :status="detail.status" />
          <span class="ph-chip">{{ detail.shareTitle || detail.shareId }}</span>
          <span class="ph-chip">{{ detail.fileCount || 0 }} 个视频</span>
          <span class="ph-chip">{{ detail.totalBytes ? formatBytes(detail.totalBytes) : '大小未知' }}</span>
        </div>
        <div class="detail-line"><span>网盘</span><span>{{ detail.cloudName || detail.cloudProviderLabel || '未知' }}</span></div>
        <div class="detail-line"><span>分享链接</span><code>{{ detail.shareUrl }}</code></div>
        <div class="detail-line"><span>分享内路径</span><code>{{ detail.sharePath || '根目录' }}</code></div>
        <div class="detail-line"><span>目标目录</span><code>{{ detail.targetPath }}</code></div>
        <div v-if="detail.error" class="detail-line"><span>错误</span><span class="danger-text">{{ detail.error }}</span></div>

        <div class="detail-title">真实文件清单</div>
        <div v-if="!(detail.files || []).length" class="ph-muted" style="font-size: 12px">
          没有记录到文件。若转存被跳过（目标目录已存在同名内容），这里会为空。
        </div>
        <div v-else class="file-list">
          <div v-for="file in detail.files" :key="file.id" class="file-row">
            <el-icon :size="13"><VideoPlay /></el-icon>
            <div class="file-main">
              <div class="file-name">{{ file.name }}</div>
              <div class="ph-muted file-path">{{ file.path }}</div>
            </div>
            <span class="file-size">{{ file.size ? formatBytes(file.size) : '未知' }}</span>
          </div>
        </div>
      </div>
    </el-drawer>

    <FileBrowserDialog
      v-model="browserVisible"
      :account-id="browserAccount.id"
      :account-name="browserAccount.name"
      :provider-label="providerLabel(browserAccount.provider)"
    />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Camera,
  CircleCheck,
  Cloudy,
  Folder,
  FolderOpened,
  Link,
  Plus,
  Refresh,
  Tickets,
  VideoPlay,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import TaskStatusTag from '../components/TaskStatusTag.vue';
import FileBrowserDialog from '../components/FileBrowserDialog.vue';
import { api } from '../api/index.js';
import { formatBytes, fromNow } from '../utils/format.js';

const providers = ref([]);
const browserVisible = ref(false);
const browserAccount = ref({ id: null, name: '', provider: '' });

function canBrowseAccount(provider) {
  const meta = providers.value.find((item) => item.value === provider);
  return Boolean(meta?.capabilities?.listDir);
}

function openBrowser(account) {
  browserAccount.value = { id: account.id, name: account.nickname || account.name, provider: account.provider };
  browserVisible.value = true;
}

const accounts = ref([]);
const defaultPath = ref('/PanHub');

// 引导式添加：第 1 步选网盘，第 2 步填凭据与路径
const addDialog = ref(false);
const addStep = ref(1);
const selectedProvider = ref({ label: '', credentialLabel: 'Cookie', credentialHint: '', capabilities: {} });
const form = reactive({ name: '', credential: '', moviePath: '', tvPath: '' });

// 添加流程：填 Cookie → 链接 → 用临时凭据浏览/新建目录 → 选出电影/剧集路径
const connecting = ref(false);
const pickerVisible = ref(false);
const pickerTarget = ref('moviePath');
const pickerMode = ref('add');       // add=临时 Cookie；edit=用已保存账号凭据
const pickerAccount = ref(null);     // 编辑模式下的账号对象

// 夸克扫码登录
const qrVisible = ref(false);
const qrLoading = ref(false);
const qrToken = ref('');
const qrSession = ref('');
const qrProvider = ref('quark');
const qrApp = ref('alipaymini');
const qrApps = ref([]);
const qrStatus = ref('waiting');
const qrExpired = ref(false);
let qrTimer = null;
const connect = reactive({
  linked: false,
  account: {},
  crumbs: [],       // [{ fid, name }]，夸克不返回父路径，前端自己维护栈
  items: [],
  loadingDir: false,
  newFolderName: '',
  creating: false,
});

const canBrowse = computed(() => Boolean(selectedProvider.value.capabilities?.listDir));
// 编辑弹窗的「选择」按正在编辑账号的网盘类型判断（不依赖添加流程的 selectedProvider）
const canEditBrowse = computed(() => pickerAccount.value?.provider === 'quark');

const currentPickerPath = computed(() =>
  connect.crumbs.length ? `/${connect.crumbs.map((item) => item.name).join('/')}` : '/',
);

function currentFid() {
  return connect.crumbs.length ? connect.crumbs[connect.crumbs.length - 1].fid : '0';
}

function resetConnect() {
  connect.linked = false;
  connect.account = {};
  connect.crumbs = [];
  connect.items = [];
  connect.newFolderName = '';
  connect.loadingDir = false;
  connect.creating = false;
  pickerVisible.value = false;
}

const qrStatusText = computed(() => ({
  waiting: '等待扫码…',
  pending: '等待扫码…',
  scanned: '已扫码，请在手机上确认',
  confirmed: '登录成功，正在保存…',
  expired: '二维码已过期',
  canceled: '已取消登录',
}[qrStatus.value] || '等待扫码…'));

function isFamilyQr(provider) {
  return provider === 'quark' || provider === 'uc';
}

function stopQrPolling() {
  if (qrTimer) {
    clearInterval(qrTimer);
    qrTimer = null;
  }
  if (!isFamilyQr(qrProvider.value) && qrSession.value) {
    api.cloud.qrLoginCancel(qrSession.value).catch(() => {});
  }
}

async function openQrLogin() {
  qrProvider.value = selectedProvider.value;
  qrVisible.value = true;
  try {
    const options = await api.cloud.qrOptions();
    qrApps.value = options.p115Apps || [];
  } catch {
    qrApps.value = [];
  }
  await startQrLogin();
}

async function startQrLogin() {
  stopQrPolling();
  qrLoading.value = true;
  qrExpired.value = false;
  qrStatus.value = 'waiting';
  qrToken.value = '';
  qrSession.value = '';
  try {
    if (isFamilyQr(qrProvider.value)) {
      const result = await api.cloud.qrToken({ provider: qrProvider.value });
      qrToken.value = result.token;
    } else {
      const result = await api.cloud.qrLoginStart({
        provider: qrProvider.value,
        app: qrApp.value,
      });
      qrSession.value = result.sessionId;
    }
    qrTimer = setInterval(pollQr, 2000);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    qrLoading.value = false;
  }
}

async function pollQr() {
  if (!qrToken.value && !qrSession.value) return;
  try {
    const family = isFamilyQr(qrProvider.value);
    const result = family
      ? await api.cloud.qrStatus(qrToken.value)
      : await api.cloud.qrLoginStatus(qrSession.value);
    qrStatus.value = result.status;
    if (result.status === 'confirmed') {
      // 先停轮询，但不要取消会话：confirm 还需要用它换凭据
      if (qrTimer) {
        clearInterval(qrTimer);
        qrTimer = null;
      }
      const saved = family
        ? await api.cloud.qrConfirm({
            token: qrToken.value,
            provider: qrProvider.value,
            serviceTicket: result.serviceTicket,
            name: form.name || undefined,
            moviePath: form.moviePath || undefined,
            tvPath: form.tvPath || undefined,
          })
        : await api.cloud.qrLoginConfirm(qrSession.value, {
            name: form.name || undefined,
            moviePath: form.moviePath || undefined,
            tvPath: form.tvPath || undefined,
          });
      ElMessage.success(`扫码登录成功：${saved.account?.nickname || providerLabel(qrProvider.value)} 已添加`);
      qrVisible.value = false;
      addDialog.value = false;
      resetConnect();
      await loadAccounts();
    } else if (result.status === 'expired' || result.status === 'canceled') {
      stopQrPolling();
      qrExpired.value = true;
    }
  } catch (error) {
    // 轮询中的网络波动不打断，继续下一次
  }
}

/** 点击输入框右侧「选择」：add 需先链接；edit 用该账号已保存凭据直接浏览 */
async function openPicker(field, mode = 'add') {
  pickerMode.value = mode;
  pickerTarget.value = field;
  connect.newFolderName = '';
  connect.crumbs = [];
  connect.items = [];
  if (mode === 'edit') {
    const account = pickerAccount.value;
    if (!account) return;
    if (account.provider !== 'quark') {
      ElMessage.info(`${providerLabel(account.provider)} 的目录接口尚未接入，请直接手填路径`);
      return;
    }
    connect.linked = true;
    connect.account = { nickname: account.nickname || account.name };
    pickerVisible.value = true;
    await loadPickerDir('0', []);
    return;
  }
  if (!canBrowse.value) {
    ElMessage.info(`${selectedProvider.value.label} 的目录接口尚未接入，请直接手填路径`);
    return;
  }
  if (!connect.linked) {
    ElMessage.warning('请先填写 Cookie 并点「链接」读取网盘目录');
    return;
  }
  pickerVisible.value = true;
}

/** 在弹窗里选中某个子文件夹：进入并把它设为当前目标路径 */
function chooseFolder(name) {
  setPath(pickerTarget.value, name);
}

// Cookie 变了就必须重新链接，避免用旧凭据的路径误导用户
function onCredentialChange() {
  if (connect.linked) resetConnect();
}

const editDialog = ref(false);
const editForm = reactive({ id: null, name: '', moviePath: '', tvPath: '', credential: '' });

const savingAccount = ref(false);
const refreshingId = ref(null);
const refreshingAll = ref(false);

const transferStats = ref({ total: 0, completed: 0, failed: 0, active: 0, totalBytes: 0 });
const transfers = ref([]);
const transfersLoading = ref(false);
const statusFilter = ref('');

const detailVisible = ref(false);
const detail = ref(null);

const PROVIDER_LABELS = { quark: '夸克', uc: 'UC', 115: '115', 123: '123', guangya: '光鸭', tianyi: '天翼' };

function providerLabel(provider) {
  return PROVIDER_LABELS[provider] || provider;
}

/** 各网盘的视觉标识（首字母 + 品牌色），用于选择网盘卡片 */
const PROVIDER_ICONS = {
  quark: { mark: '夸', color: '#5b6cff', bg: 'rgba(91, 108, 255, 0.14)' },
  uc: { mark: 'UC', color: '#e8622c', bg: 'rgba(232, 98, 44, 0.14)' },
  '115': { mark: '115', color: '#1e9e6a', bg: 'rgba(30, 158, 106, 0.14)' },
  '123': { mark: '123', color: '#0d8ecf', bg: 'rgba(13, 142, 207, 0.14)' },
  guangya: { mark: '鸭', color: '#d4a017', bg: 'rgba(212, 160, 23, 0.14)' },
  tianyi: { mark: '翼', color: '#2f7de1', bg: 'rgba(47, 125, 225, 0.14)' },
};

function providerIcon(provider) {
  return PROVIDER_ICONS[provider] || { mark: '云', color: 'var(--ph-accent)', bg: 'var(--ph-accent-soft)' };
}

/** 整理后的文件名：优先 savedNames（转存扫描到的实际文件名） */
function finalName(row) {
  const names = row.savedNames || [];
  return names[0] || row.shareTitle || row.resourceTitle || row.shareId || '—';
}

/** 整理后的完整路径：目标目录 + 文件名 */
function finalPath(row) {
  const name = finalName(row);
  const base = String(row.targetPath || '').replace(/\/+$/, '');
  if (!base) return name;
  if (name.startsWith('/')) return name;
  return `${base}/${name}`;
}

function statusText(status) {
  return { online: '在线', offline: '登录态失效', unknown: '状态未知' }[status] || status;
}

async function loadProviders() {
  try {
    providers.value = (await api.cloud.providers()) || [];
  } catch (error) {
    ElMessage.error(error.message);
  }
}

/* ---------------- 多账号：引导式添加 / 编辑 / 删除 ---------------- */

function openAddAccount() {
  addStep.value = 1;
  selectedProvider.value = { label: '', credentialLabel: 'Cookie', credentialHint: '', capabilities: {} };
  form.name = '';
  form.credential = '';
  form.moviePath = '';
  form.tvPath = '';
  pickerMode.value = 'add';
  pickerAccount.value = null;
  resetConnect();
  addDialog.value = true;
}

/* ---------------- 添加流程：临时 Cookie 连接 + 目录选择/新建 ---------------- */

async function connectAccount() {
  const credential = form.credential.trim();
  if (!credential) {
    ElMessage.warning('请先填写 Cookie');
    return;
  }
  if (!selectedProvider.value.capabilities?.listDir) {
    ElMessage.info(`${selectedProvider.value.label} 的目录接口尚未接入，请直接手填转存路径`);
    return;
  }
  connecting.value = true;
  resetConnect();
  try {
    const result = await api.cloud.connectCredential({ credential, pdirFid: '0' });
    connect.linked = true;
    connect.account = result.account || {};
    connect.items = result.items || [];
    ElMessage.success('链接成功，已读取网盘根目录');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    connecting.value = false;
  }
}

async function loadPickerDir(pdirFid, crumbs) {
  connect.loadingDir = true;
  try {
    const payload = {
      pdirFid: String(pdirFid || '0'),
      pageSize: 200,
    };
    if (pickerMode.value === 'edit') payload.accountId = pickerAccount.value?.id;
    else payload.credential = form.credential.trim();
    const result = await api.cloud.browseCredential(payload);
    connect.items = result.items || [];
    connect.crumbs = crumbs;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    connect.loadingDir = false;
  }
}

function enterDir(item) {
  loadPickerDir(item.fid, [...connect.crumbs, { fid: item.fid, name: item.name }]);
}

function goToCrumb(index) {
  const crumbs = index < 0 ? [] : connect.crumbs.slice(0, index + 1);
  loadPickerDir(crumbs.length ? crumbs[crumbs.length - 1].fid : '0', crumbs);
}

function buildPickerPath(extraName) {
  const base = currentPickerPath.value;
  if (!extraName) return base;
  return base === '/' ? `/${extraName}` : `${base}/${extraName}`;
}

function setPath(field, extraName) {
  const path = buildPickerPath(extraName);
  const target = pickerMode.value === 'edit' ? editForm : form;
  target[field] = path;
  pickerVisible.value = false;
  ElMessage.success(`已设为${field === 'moviePath' ? '电影' : '剧集'}转存路径：${path}`);
}

async function createFolder() {
  const name = connect.newFolderName.trim();
  if (!name) {
    ElMessage.warning('请填写文件夹名称');
    return;
  }
  connect.creating = true;
  try {
    const payload = {
      parentFid: currentFid(),
      name,
    };
    if (pickerMode.value === 'edit') payload.accountId = pickerAccount.value?.id;
    else payload.credential = form.credential.trim();
    await api.cloud.mkdirCredential(payload);
    ElMessage.success(`已创建文件夹「${name}」`);
    connect.newFolderName = '';
    await loadPickerDir(currentFid(), connect.crumbs);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    connect.creating = false;
  }
}

function pickProvider(item) {
  if (!item.capabilities.transfer) {
    ElMessage.info(`${item.label} 的文件接口尚未接入，只能保存凭据`);
  }
  selectedProvider.value = item;
  addStep.value = 2;
}

async function saveAccount() {
  const credential = form.credential.trim();
  if (!credential) {
    ElMessage.warning(`请填写${selectedProvider.value.credentialLabel || '凭据'}`);
    return;
  }
  savingAccount.value = true;
  try {
    const result = await api.cloud.createAccount({
      provider: selectedProvider.value.value,
      credential,
      name: form.name.trim() || null,
      moviePath: form.moviePath.trim() || null,
      tvPath: form.tvPath.trim() || null,
    });
    if (result.verified) ElMessage.success(`账号已添加：${result.account.nickname || result.account.name}`);
    else ElMessage.success('凭据已保存（该网盘接口尚未接入，无法验证）');
    addDialog.value = false;
    await Promise.all([loadAccounts(), loadProviders()]);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    savingAccount.value = false;
  }
}

function openEditAccount(item) {
  editForm.id = item.id;
  editForm.name = item.name || '';
  editForm.moviePath = item.moviePath || '';
  editForm.tvPath = item.tvPath || '';
  editForm.credential = '';
  pickerAccount.value = item;
  editDialog.value = true;
}

async function saveEdit() {
  savingAccount.value = true;
  try {
    await api.cloud.updateAccount(editForm.id, {
      name: editForm.name.trim() || undefined,
      moviePath: editForm.moviePath.trim(),
      tvPath: editForm.tvPath.trim(),
    });
    // 填了 Cookie 才更新凭据，避免误清空
    if (editForm.credential.trim()) {
      await api.cloud.sync({ accountId: editForm.id, credential: editForm.credential.trim() });
    }
    ElMessage.success('已保存');
    editDialog.value = false;
    await loadAccounts();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    savingAccount.value = false;
  }
}

async function makeDefault(item) {
  try {
    await api.cloud.setDefaultAccount(item.id);
    ElMessage.success(`${item.nickname || item.name} 已设为默认账号`);
    await loadAccounts();
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function removeAccount(item) {
  try {
    await ElMessageBox.confirm(
      `删除「${item.nickname || item.name}」只会移除保存的凭据与配置，不会删除网盘里的任何文件。`,
      '删除网盘账号',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' },
    );
  } catch {
    return;
  }
  try {
    await api.cloud.deleteAccount(item.id);
    ElMessage.success('已删除');
    await Promise.all([loadAccounts(), loadProviders()]);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function refreshOne(item) {
  refreshingId.value = item.id;
  try {
    const result = await api.cloud.refreshAccount(item.id);
    ElMessage.success(`账号在线：${result.account?.nickname || item.name}`);
    await loadAccounts();
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    refreshingId.value = null;
  }
}

async function refreshAllAccounts() {
  const target = accounts.value.filter((item) => item.provider === 'quark');
  if (!target.length) {
    ElMessage.info('还没有可检测的账号');
    return;
  }
  refreshingAll.value = true;
  let ok = 0;
  for (const item of target) {
    try {
      await api.cloud.refreshAccount(item.id);
      ok += 1;
    } catch {
      /* 单个失败不打断整体 */
    }
  }
  refreshingAll.value = false;
  ElMessage.success(`检测完成：${ok}/${target.length} 个账号在线`);
  await loadAccounts();
}

async function loadAccounts() {
  try {
    const list = await api.cloud.accounts();
    accounts.value = list || [];
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function loadStats() {
  try {
    transferStats.value = await api.transfers.stats();
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function loadTransfers() {
  transfersLoading.value = true;
  try {
    const result = await api.transfers.list({
      status: statusFilter.value || undefined,
      pageSize: 20,
    });
    transfers.value = result.items || [];
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    transfersLoading.value = false;
  }
}

async function openDetail(row) {
  detailVisible.value = true;
  detail.value = null;
  try {
    detail.value = await api.transfers.detail(row.id);
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function retry(row) {
  try {
    await api.transfers.retry(row.id);
    ElMessage.success('已重新排队，可在任务中心查看进度');
    await loadTransfers();
  } catch (error) {
    ElMessage.error(error.message);
  }
}

onBeforeUnmount(stopQrPolling);

onMounted(async () => {
  await loadProviders();
  await loadAccounts();
  try {
    const settings = await api.settings.list();
    const target = (settings || []).find((item) => item.key === 'quark.targetPath');
    if (target?.value) defaultPath.value = target.value;
  } catch {
    /* 读取失败时用默认 /PanHub */
  }
  await Promise.all([loadStats(), loadTransfers()]);
});
</script>

<style scoped>
.empty-accounts {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px 4px;
  color: var(--ph-text-2);
}
.empty-accounts b {
  color: var(--ph-text);
  font-size: 13px;
}
.empty-accounts p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--ph-text-3);
  line-height: 1.6;
}
.empty-accounts > div {
  flex: 1;
  min-width: 0;
}
.account-list {
  display: grid;
  gap: 12px;
}
.account-card {
  border: 1px solid var(--ph-border);
  border-radius: 11px;
  padding: 12px 14px;
  background: var(--ph-panel-2);
}
.account-top {
  display: flex;
  align-items: center;
  gap: 10px;
}
.account-avatar {
  width: 36px;
  height: 36px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--ph-accent-soft);
  color: var(--ph-accent);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 15px;
}
.account-info {
  flex: 1;
  min-width: 0;
}
.account-name {
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.account-sub {
  font-size: 11.5px;
  color: var(--ph-text-3);
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
}
.account-actions {
  display: flex;
  gap: 2px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.account-paths {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed var(--ph-border);
  font-size: 11.5px;
}
.path-item {
  display: flex;
  align-items: center;
  gap: 6px;
}
.path-label {
  color: var(--ph-text-3);
}
.path-item code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-3);
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--ph-text-2);
}
.account-warn {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--ph-warn);
}
.provider-pick {
  display: grid;
  gap: 9px;
}
.pick-card {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.pick-card:hover {
  border-color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.pick-card.disabled {
  border-style: dashed;
}
.pick-main {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pick-icon {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: -0.5px;
}
.pick-name {
  font-size: 13px;
  font-weight: 600;
}
.pick-desc {
  font-size: 11.5px;
  color: var(--ph-text-3);
  margin-top: 3px;
  line-height: 1.6;
}
.account-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.form-item {
  flex: 1;
  min-width: 0;
}
.form-row {
  display: flex;
  gap: 12px;
}
.form-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ph-text-2);
  margin-bottom: 5px;
}
.form-hint {
  font-size: 11px;
  color: var(--ph-text-3);
  margin-top: 5px;
  line-height: 1.6;
}
.link-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.link-row .form-hint {
  margin-top: 0;
  flex: 1;
  min-width: 0;
}
.link-ok {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ph-success);
  font-weight: 600;
}
.picker-unlinked {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px 16px;
  color: var(--ph-text-3);
  text-align: center;
}
.picker-unlinked p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
}
.picker-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 9px;
}
.picker-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ph-text-2);
}
.picker-crumb {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-bottom: 9px;
}
.picker-crumb .crumb {
  border: none;
  background: transparent;
  color: var(--ph-accent);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
}
.picker-crumb .crumb:hover {
  background: var(--ph-accent-soft);
}
.picker-crumb .sep {
  color: var(--ph-text-3);
  font-size: 12px;
}
.picker-empty {
  font-size: 11.5px;
  padding: 6px 0;
}
.picker-list {
  display: grid;
  gap: 4px;
  max-height: 210px;
  overflow-y: auto;
}
.picker-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 6px;
  background: var(--ph-panel);
}
.dir-name {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  border: none;
  background: transparent;
  color: var(--ph-text);
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
  padding: 4px 2px;
}
.dir-name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dir-name:hover {
  color: var(--ph-accent);
}
.picker-current {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px dashed var(--ph-border);
  font-size: 11.5px;
  color: var(--ph-text-3);
}
.picker-current code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-3);
  padding: 1px 5px;
  border-radius: 4px;
  color: var(--ph-text-2);
}
.provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 12px;
}
.provider-card {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  padding: 12px 13px;
  background: var(--ph-panel);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.provider-card.ready {
  border-color: var(--ph-accent);
}
.provider-card.partial {
  border-style: dashed;
}
.provider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.provider-name {
  font-size: 13px;
  font-weight: 600;
}
.provider-caps {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.provider-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--ph-text-3);
}
.provider-actions {
  display: flex;
  gap: 8px;
  margin-top: auto;
}
.credential-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.credential-warn {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 12px;
  line-height: 1.65;
  color: var(--ph-warn);
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-warn);
  border-radius: 8px;
  padding: 9px 11px;
}
.notice-block {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  font-size: 13px;
}
.notice-block p {
  margin: 6px 0 10px;
  font-size: 12.5px;
  line-height: 1.7;
}
.notice-block code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-2);
  padding: 1px 5px;
  border-radius: 4px;
}
.account-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--ph-accent-soft);
  color: var(--ph-accent);
  font-weight: 700;
  flex: none;
}
.account-name {
  font-size: 13.5px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quota {
  margin-top: 12px;
}
.quota-bar {
  height: 6px;
  border-radius: 4px;
  background: var(--ph-panel-2);
  overflow: hidden;
}
.quota-bar span {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--ph-accent), var(--ph-accent-2, #7c9cff));
  transition: width 0.3s ease;
}
.quota-text {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--ph-text-3);
}
.mini-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.mini-grid > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mini-grid b {
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.mini-grid span {
  font-size: 11px;
  color: var(--ph-text-3);
}
.danger-text {
  color: var(--ph-danger);
}
.cell-title {
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cell-title:hover {
  color: var(--ph-accent);
}
.cell-sub {
  font-size: 11px;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail-line {
  display: flex;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--ph-border);
  font-size: 12.5px;
}
.detail-line > span:first-child {
  width: 84px;
  flex: none;
  color: var(--ph-text-3);
}
.detail-line code {
  font-family: var(--ph-mono);
  font-size: 11.5px;
  word-break: break-all;
}
.detail-title {
  margin: 16px 0 8px;
  font-size: 13px;
  font-weight: 650;
}
.file-list {
  border: 1px solid var(--ph-border);
  border-radius: 8px;
  overflow: hidden;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--ph-border);
  font-size: 12px;
}
.file-row:last-child {
  border-bottom: none;
}
.file-main {
  flex: 1;
  min-width: 0;
}
.file-name {
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-path {
  font-size: 10.5px;
  font-family: var(--ph-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-size {
  flex: none;
  font-size: 11px;
  color: var(--ph-text-3);
}
.qr-entry {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}
.qr-body {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.qr-image-wrap {
  position: relative;
  width: 260px;
  height: 260px;
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  overflow: hidden;
  background: #fff;
}
.qr-image-wrap img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.qr-expired {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--ph-text);
}
.qr-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
  font-size: 13px;
  color: var(--ph-accent);
}
</style>
