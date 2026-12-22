<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEdit ? '编辑媒体服务器' : '添加媒体服务器'"
    width="min(560px, 94vw)"
    :close-on-click-modal="false"
    @update:model-value="$emit('update:modelValue', $event)"
    @open="handleOpen"
  >
    <el-form label-position="top" @submit.prevent>
      <el-form-item label="服务器类型" required>
        <el-select v-model="form.type" style="width: 100%">
          <el-option v-for="item in types" :key="item.value" :label="item.label" :value="item.value">
            <div class="type-option">
              <span>{{ item.label }}</span>
              <span class="ph-chip" :class="item.authMode === 'password' ? 'warn' : 'accent'">
                {{ item.authMode === 'password' ? '账号登录' : 'API Key' }}
              </span>
            </div>
          </el-option>
        </el-select>
      </el-form-item>

      <el-form-item label="名称" required>
        <el-input v-model="form.name" maxlength="64" :placeholder="isPasswordAuth ? '例如：飞牛影视 / 客厅 Emby' : '例如：家里 Emby / 客厅 Jellyfin'" />
      </el-form-item>

      <el-form-item label="服务地址" required>
        <el-input v-model="form.baseUrl" :placeholder="baseUrlPlaceholder" />
      </el-form-item>

      <template v-if="isPasswordAuth">
        <el-form-item label="飞牛影视账号" required>
          <el-input v-model="form.username" placeholder="飞牛影视的登录账号（不是飞牛 OS 的设备账号）" />
        </el-form-item>
        <el-form-item :label="isEdit ? '密码（留空表示不修改）' : '密码'" :required="!isEdit">
          <el-input v-model="form.password" type="password" show-password autocomplete="new-password" />
          <div v-if="isEdit && server?.hasPassword" class="field-hint">已保存密码，留空即不修改。</div>
        </el-form-item>
        <el-form-item label="设备访问码（可选）">
          <el-input v-model="form.accessCode" placeholder="影视设置里开启「设备访问码」时才需要填写" />
        </el-form-item>
        <el-form-item label="外网播放地址（可选）">
          <el-input v-model="form.playHost" placeholder="例如 https://media.example.com" />
        </el-form-item>
        <el-form-item label="文件路径补全地址（可选）">
          <el-input v-model="form.jellyfinBaseUrl" placeholder="例如 http://192.168.1.10:8005" />
        </el-form-item>
      </template>

      <template v-else>
        <el-form-item :label="isEdit ? 'API Key（留空表示不修改）' : 'API Key'" :required="!isEdit">
          <el-input
            v-model="form.apiKey"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="在 Emby/Jellyfin 后台 → 高级 → API 密钥 中创建"
          />
        </el-form-item>
        <el-form-item label="用户 ID（可留空）">
          <el-input v-model="form.userId" placeholder="留空则自动使用管理员账号" />
        </el-form-item>
      </template>

      <el-form-item label="自动同步">
        <div class="ph-row" style="width: 100%">
          <el-switch v-model="form.syncEnabled" />
          <span class="ph-muted" style="font-size: 14.5px">开启后按间隔自动同步媒体库；关闭仅保留手动同步，添加后仍会立即同步一次</span>
        </div>
      </el-form-item>
      <el-form-item v-if="form.syncEnabled" label="同步间隔（分钟）">
        <el-input-number v-model="form.syncIntervalMinutes" :min="5" :max="43200" :step="30" style="width: 180px" />
        <span class="ph-muted" style="margin-left: 10px; font-size: 14.5px">建议 180–720 分钟</span>
      </el-form-item>
      <el-form-item label="自动追更">
        <div class="ph-row" style="width: 100%">
          <el-switch v-model="form.autoFollowOngoing" :disabled="!cloudReady" />
          <span class="ph-muted" style="font-size: 14.5px">同步并匹配 TMDB 后，自动为连载中的剧集开启追更（需先配置 TMDB API Key 与网盘）</span>
        </div>
        <div v-if="!cloudReady" class="field-hint" style="color: var(--ph-warn)">
          尚未添加网盘，新添加媒体库时不会自动追更和补缺，请先到「网盘管理」添加网盘账号
        </div>
      </el-form-item>
    </el-form>

    <div v-if="testResult" class="test-result" :class="testResult.ok ? 'success' : 'error'">
      <div class="ph-row" style="gap: 8px; align-items: flex-start">
        <el-icon><CircleCheckFilled v-if="testResult.ok" /><CircleCloseFilled v-else /></el-icon>
        <div style="flex: 1; min-width: 0">
          <template v-if="testResult.ok">
            <div>
              连接成功：
              <strong>{{ testResult.serverName || '未知服务器' }}</strong>
              <span class="ph-muted"> · {{ testResult.version ? `v${testResult.version} · ` : '' }}{{ testResult.latencyMs }}ms</span>
            </div>
            <div v-if="testResult.apiBasePath" class="ph-muted" style="font-size: 14px; margin-top: 2px">
              API 路径：{{ testResult.apiBasePath }}
            </div>
            <div v-if="testResult.libraries?.length" class="lib-list">
              <span class="ph-chip" v-for="lib in testResult.libraries" :key="lib.externalId">
                {{ lib.name }}{{ lib.collectionType ? ` · ${lib.collectionType}` : '' }}
              </span>
            </div>
            <ul v-if="testResult.warnings?.length" class="warnings">
              <li v-for="item in testResult.warnings" :key="item">{{ item }}</li>
            </ul>
          </template>
          <template v-else>
            <div><strong>连接失败</strong></div>
            <div style="margin-top: 2px">{{ testError }}</div>
          </template>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ph-row" style="justify-content: space-between">
        <el-button :loading="testing" @click="handleTest">测试连接</el-button>
        <div class="ph-row">
          <el-button @click="$emit('update:modelValue', false)">取消</el-button>
          <el-button type="primary" :loading="saving" @click="handleSave">
            {{ isEdit ? '保存修改' : '添加服务器' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { CircleCheckFilled, CircleCloseFilled } from '@element-plus/icons-vue';
import { api } from '../api/index.js';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  server: { type: Object, default: null },
  types: { type: Array, default: () => [] },
});
const emit = defineEmits(['update:modelValue', 'saved']);

const form = reactive({
  type: 'emby',
  name: '',
  baseUrl: '',
  apiKey: '',
  userId: '',
  username: '',
  password: '',
  accessCode: '',
  playHost: '',
  jellyfinBaseUrl: '',
  syncEnabled: false,
  syncIntervalMinutes: 360,
  autoFollowOngoing: false,
});

const testing = ref(false);
const saving = ref(false);
const cloudReady = ref(true);
const testResult = ref(null);
const testError = ref('');

const isEdit = computed(() => Boolean(props.server?.id));
const currentType = computed(() => props.types.find((item) => item.value === form.type));
const isPasswordAuth = computed(() => currentType.value?.authMode === 'password' || form.type === 'fnos');

const baseUrlPlaceholder = computed(() =>
  isPasswordAuth.value
    ? 'http://192.168.1.10:5666 或 https://fnos.net/你的FN_ID'
    : 'http://192.168.1.10:8096 或 http://192.168.1.10:8096/emby',
);

async function refreshCloudReady() {
  try {
    const [providers, accounts] = await Promise.all([api.cloud.providers(), api.cloud.accounts()]);
    const transferable = new Set(
      (providers || []).filter((item) => item.capabilities?.transfer).map((item) => item.value),
    );
    cloudReady.value = (accounts || []).some((item) => transferable.has(item.provider));
  } catch {
    cloudReady.value = true;
  }
}

function handleOpen() {
  testResult.value = null;
  testError.value = '';
  refreshCloudReady();
  const base = {
    type: 'emby',
    name: '',
    baseUrl: '',
    apiKey: '',
    userId: '',
    username: '',
    password: '',
    accessCode: '',
    playHost: '',
    jellyfinBaseUrl: '',
    syncEnabled: false,
    syncIntervalMinutes: 360,
    autoFollowOngoing: false,
  };
  if (props.server) {
    Object.assign(form, base, {
      type: props.server.type,
      name: props.server.name,
      baseUrl: props.server.baseUrl,
      userId: props.server.userId || '',
      username: props.server.username || '',
      playHost: props.server.playHost || '',
      jellyfinBaseUrl: props.server.jellyfinBaseUrl || '',
      syncEnabled: Boolean(props.server.syncEnabled),
      syncIntervalMinutes: props.server.syncIntervalMinutes || 360,
      autoFollowOngoing: Boolean(props.server.autoFollowOngoing),
    });
  } else {
    Object.assign(form, base);
  }
}

function validate(requireCredential = true) {
  if (!form.name.trim()) {
    ElMessage.warning('请填写服务器名称');
    return false;
  }
  if (!form.baseUrl.trim()) {
    ElMessage.warning('请填写服务地址');
    return false;
  }
  if (isPasswordAuth.value) {
    if (!form.username.trim()) {
      ElMessage.warning('请填写飞牛影视账号');
      return false;
    }
    if (requireCredential && !form.password) {
      ElMessage.warning('请填写飞牛影视密码');
      return false;
    }
  } else if (requireCredential && !form.apiKey.trim()) {
    ElMessage.warning('请填写 API Key');
    return false;
  }
  return true;
}

async function handleTest() {
  if (!validate(!isEdit)) return;
  testing.value = true;
  testError.value = '';
  testResult.value = null;
  try {
    let result;
    const credentialChanged = isPasswordAuth.value ? Boolean(form.password) : Boolean(form.apiKey.trim());
    if (isEdit.value && !credentialChanged) {
      result = await api.servers.test(props.server.id);
    } else {
      const payload = {
        type: form.type,
        baseUrl: form.baseUrl,
        userId: form.userId,
      };
      if (isPasswordAuth.value) {
        payload.username = form.username;
        payload.password = form.password;
        payload.accessCode = form.accessCode;
        payload.playHost = form.playHost;
        payload.jellyfinBaseUrl = form.jellyfinBaseUrl;
      } else {
        payload.apiKey = form.apiKey;
      }
      result = await api.servers.testConfig(payload);
    }
    testResult.value = { ...result, ok: true };
  } catch (error) {
    testResult.value = { ok: false };
    testError.value = error.message;
  } finally {
    testing.value = false;
  }
}

async function handleSave() {
  if (!validate(!isEdit)) return;
  saving.value = true;
  try {
    const payload = {
      name: form.name.trim(),
      type: form.type,
      baseUrl: form.baseUrl.trim(),
      userId: form.userId.trim(),
      syncEnabled: form.syncEnabled,
      syncIntervalMinutes: form.syncIntervalMinutes,
    };
    const autoFollowBlocked = form.autoFollowOngoing && !cloudReady.value;
    payload.autoFollowOngoing = autoFollowBlocked ? false : form.autoFollowOngoing;
    if (isPasswordAuth.value) {
      payload.username = form.username.trim();
      if (form.password) payload.password = form.password;
      if (form.accessCode) payload.accessCode = form.accessCode;
      payload.playHost = form.playHost.trim();
      payload.jellyfinBaseUrl = form.jellyfinBaseUrl.trim();
    } else if (form.apiKey.trim()) {
      payload.apiKey = form.apiKey;
    }

    if (isEdit.value) {
      await api.servers.update(props.server.id, payload);
      ElMessage.success('已保存修改');
    } else {
      await api.servers.create(payload);
      ElMessage.success('已添加，正在后台探测并同步媒体库');
    }
    if (autoFollowBlocked) {
      ElMessage.warning('尚未添加网盘，未开启自动追更与自动补缺；请先在「网盘管理」添加网盘账号');
    }
    emit('saved');
    emit('update:modelValue', false);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.type-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.field-hint {
  font-size: 14.5px;
  color: var(--ph-text-3);
  line-height: 1.6;
  margin-top: 4px;
}
.test-result {
  margin-top: 4px;
  border-radius: 10px;
  padding: 12px 14px;
  font-size: 14.5px;
  line-height: 1.6;
}
.test-result.success {
  background: var(--ph-success-soft);
  color: var(--ph-success);
}
.test-result.error {
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
}
.test-result .lib-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.test-result .warnings {
  margin: 8px 0 0;
  padding-left: 16px;
  color: var(--ph-warn);
}
</style>
