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
        <div v-if="currentType?.description" class="field-hint">{{ currentType.description }}</div>
      </el-form-item>

      <el-form-item label="名称" required>
        <el-input v-model="form.name" maxlength="64" :placeholder="isPasswordAuth ? '例如：飞牛影视 / 客厅 Emby' : '例如：家里 Emby / 客厅 Jellyfin'" />
      </el-form-item>

      <el-form-item label="服务地址" required>
        <el-input v-model="form.baseUrl" :placeholder="baseUrlPlaceholder" />
        <div class="field-hint">{{ baseUrlHint }}</div>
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
          <div v-if="isEdit && server?.accessCodeEnabled" class="field-hint">
            当前已配置访问码：{{ server.accessCodeMask }}，留空即不修改。
          </div>
        </el-form-item>
        <el-form-item label="外网播放地址（可选）">
          <el-input v-model="form.playHost" placeholder="例如 https://media.example.com" />
          <div class="field-hint">仅用于生成跳转链接，不参与同步。</div>
        </el-form-item>
        <el-form-item label="文件路径补全地址（可选）">
          <el-input v-model="form.jellyfinBaseUrl" placeholder="例如 http://192.168.1.10:8005" />
          <div class="field-hint">
            本地直连（http + 5666）会自动用 8005 端口补全文件路径。FN Connect / 反代 / DDNS 远程访问时 8005 通常不可达，
            可在此填写自行暴露的 Jellyfin 兼容层地址；留空则跳过补全，不影响媒体库同步。
          </div>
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
          <div v-if="isEdit && server?.apiKeyMask" class="field-hint">当前密钥：{{ server.apiKeyMask }}</div>
        </el-form-item>
        <el-form-item label="用户 ID（可留空）">
          <el-input v-model="form.userId" placeholder="留空则自动使用管理员账号" />
        </el-form-item>
      </template>

      <el-form-item label="自动同步">
        <div class="ph-row" style="width: 100%">
          <el-switch v-model="form.syncEnabled" />
          <span class="ph-muted" style="font-size: 12.5px">开启后按间隔自动同步媒体库</span>
        </div>
      </el-form-item>
      <el-form-item v-if="form.syncEnabled" label="同步间隔（分钟）">
        <el-input-number v-model="form.syncIntervalMinutes" :min="5" :max="43200" :step="30" style="width: 180px" />
        <span class="ph-muted" style="margin-left: 10px; font-size: 12.5px">建议 180–720 分钟</span>
      </el-form-item>
      <el-form-item v-if="!isEdit" label="自动追更">
        <div class="ph-row" style="width: 100%">
          <el-switch v-model="form.autoFollowOngoing" />
          <span class="ph-muted" style="font-size: 12.5px">同步完成后，自动为连载中的剧集开启追更</span>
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
            <div v-if="testResult.apiBasePath" class="ph-muted" style="font-size: 12px; margin-top: 2px">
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

const baseUrlHint = computed(() =>
  isPasswordAuth.value
    ? '局域网填 http://IP:5666（带不带 /v 都会探测）。远程访问填 FN Connect 官方地址 https://fnos.net/你的FN_ID，系统会自动解析到中继域名；也可以直接填中继域名 https://你的FN_ID.fnos.net。'
    : '从 Docker 容器访问时请用局域网 IP，不要用 127.0.0.1。地址可带或不带 /emby 前缀，系统会自动探测。',
);

function handleOpen() {
  testResult.value = null;
  testError.value = '';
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
    if (!isEdit) payload.autoFollowOngoing = form.autoFollowOngoing;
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
      ElMessage.success('已添加，正在后台登录并探测媒体库');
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
  font-size: 12.5px;
  color: var(--ph-text-3);
  line-height: 1.6;
  margin-top: 4px;
}
.test-result {
  margin-top: 4px;
  border-radius: 10px;
  padding: 12px 14px;
  font-size: 12.5px;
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
