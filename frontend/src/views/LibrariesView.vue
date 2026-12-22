<template>
  <div>
    <PageHeader title="媒体服务器" description="接入 Emby / Jellyfin / 飞牛影视，统一同步影视元数据与入库情况。">
      <template #actions>
        <el-button @click="$router.push('/media')">
          <el-icon><Film /></el-icon>
          <span>返回影视库</span>
        </el-button>
        <el-button :loading="loading" @click="load">
          <el-icon><Refresh /></el-icon>
          <span>刷新</span>
        </el-button>
        <el-button type="primary" :loading="checkingAdd" @click="openCreate">
          <el-icon><Plus /></el-icon>
          <span>添加媒体服务器</span>
        </el-button>
      </template>
    </PageHeader>

    <div v-if="loading" class="ph-grid cols-2">
      <div v-for="n in 2" :key="n" class="ph-card pad">
        <el-skeleton :rows="4" animated />
      </div>
    </div>

    <template v-else>
      <div v-if="!servers.length" class="ph-card">
        <EmptyState
          :icon="Monitor"
          title="还没有媒体服务器"
          description="PanHub 需要连接至少一台 Emby 或 Jellyfin 才能同步媒体库。添加后会自动探测服务器信息与媒体库列表。"
        >
          <template #actions>
            <el-button type="primary" @click="openCreate">添加第一台服务器</el-button>
          </template>
        </EmptyState>
      </div>

      <div v-else class="ph-grid cols-2">
        <article v-for="server in servers" :key="server.id" class="ph-card server-card">
          <div class="server-head">
            <div class="server-icon" :class="server.type">{{ typeShort(server.type) }}</div>
            <div style="flex: 1; min-width: 0">
              <div class="server-name">
                {{ server.name }}
                <span class="ph-chip">{{ server.typeLabel }}</span>
                <span v-if="server.compatibility && server.compatibility.verified === false" class="ph-chip warn">兼容性未验证</span>
              </div>
              <div class="server-url">{{ server.baseUrl }}</div>
            </div>
            <div class="ph-row" style="gap: 6px">
              <span class="ph-dot" :class="server.status" />
              <span class="ph-muted" style="font-size: 14.5px">{{ statusLabel(server.status) }}</span>
            </div>
          </div>

          <div class="ph-row wrap" style="gap: 6px">
            <span class="ph-chip">
              <el-icon><Connection /></el-icon>
              {{ server.serverName || '未获取服务器名' }}
              <template v-if="server.serverVersion"> · v{{ server.serverVersion }}</template>
            </span>
            <span class="ph-chip">
              <el-icon><Timer /></el-icon>
              同步：{{ fromNow(server.lastSyncAt) }}
            </span>
            <span class="ph-chip">
              <el-icon><Refresh /></el-icon>
              {{ server.syncEnabled ? '进入页面自动同步' : '仅手动同步' }}
            </span>
            <span class="ph-chip">
              {{ server.authMode === 'password' ? `账号 ${server.username || '未配置'}` : `Key ${server.apiKeyMask || '未配置'}` }}
            </span>
          </div>

          <div class="server-stats">
            <div class="server-stat"><b>{{ server.counts.libraries }}</b><span>媒体库</span></div>
            <div class="server-stat"><b>{{ server.counts.movies }}</b><span>电影</span></div>
            <div class="server-stat"><b>{{ server.counts.series }}</b><span>电视剧</span></div>
            <div class="server-stat"><b>{{ server.counts.files }}</b><span>文件</span></div>
          </div>

          <div v-if="server.status === 'offline' && server.statusMessage" class="server-warning">
            连接失败：{{ server.statusMessage }}
          </div>
          <div
            v-else-if="server.compatibility && server.compatibility.warnings && server.compatibility.warnings.length"
            class="server-warning"
          >
            {{ server.compatibility.warnings[0] }}
          </div>

          <div class="server-actions">
            <el-button size="small" :loading="testingId === server.id" @click="test(server)">
              <el-icon><Link /></el-icon>
              <span>测试连接</span>
            </el-button>
            <el-button size="small" type="primary" :loading="syncingId === server.id" @click="sync(server)">
              <el-icon><Refresh /></el-icon>
              <span>立即同步</span>
            </el-button>
            <router-link :to="`/libraries/${server.id}`">
              <el-button size="small">
                <el-icon><Files /></el-icon>
                <span>媒体库详情</span>
              </el-button>
            </router-link>
            <el-button size="small" @click="openEdit(server)">
              <el-icon><Edit /></el-icon>
              <span>编辑</span>
            </el-button>
            <el-button size="small" type="danger" plain @click="remove(server)">
              <el-icon><Delete /></el-icon>
              <span>删除</span>
            </el-button>
          </div>
        </article>

        <button type="button" class="ph-card add-server" @click="openCreate">
          <el-icon :size="22"><Plus /></el-icon>
          <span class="add-title">添加另一台服务器</span>
          <span class="ph-muted">支持 Emby、Jellyfin、飞牛影视</span>
        </button>
      </div>

      <section class="ph-card" style="margin-top: 18px">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Collection /></el-icon>
            媒体库
          </span>
          <span class="ph-muted" style="font-size: 14px">共 {{ collections.length }} 个</span>
        </div>
        <div class="ph-card-body">
          <div class="entry-row">
            <router-link to="/media" class="entry-chip">
              <el-icon><Files /></el-icon>
              <span>全部影视</span>
            </router-link>
            <router-link :to="{ path: '/media', query: { type: 'movie' } }" class="entry-chip">
              <el-icon><Film /></el-icon>
              <span>电影</span>
            </router-link>
            <router-link :to="{ path: '/media', query: { type: 'series' } }" class="entry-chip">
              <el-icon><VideoCamera /></el-icon>
              <span>电视剧</span>
            </router-link>
            <router-link :to="{ path: '/media', query: { type: 'collection' } }" class="entry-chip">
              <el-icon><Collection /></el-icon>
              <span>电影合集</span>
            </router-link>
            <router-link to="/missing" class="entry-chip">
              <el-icon><Warning /></el-icon>
              <span>缺失剧集</span>
            </router-link>
          </div>
          <el-table v-if="collections.length" :data="collections" size="small" style="margin-top: 12px">
            <el-table-column label="媒体库" min-width="180">
              <template #default="{ row }">
                <div class="ph-row" style="gap: 8px">
                  <span class="ph-dot" :class="row.serverStatus" />
                  <span style="font-weight: 600">{{ row.name }}</span>
                  <span v-if="!row.supported" class="ph-chip">非影视库</span>
                </div>
                <div class="ph-muted" style="font-size: 14.5px">{{ row.serverName }} · {{ row.serverType }}</div>
              </template>
            </el-table-column>
            <el-table-column label="类型" width="110">
              <template #default="{ row }">
                <span class="ph-chip">{{ collectionTypeLabel(row.collectionType) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="条目" width="90" align="right">
              <template #default="{ row }">{{ row.itemCount }}</template>
            </el-table-column>
            <el-table-column label="电影文件" width="100" align="right">
              <template #default="{ row }">{{ row.movieFileCount }}</template>
            </el-table-column>
            <el-table-column label="剧集" width="90" align="right">
              <template #default="{ row }">{{ row.seriesCount }}</template>
            </el-table-column>
            <el-table-column label="操作" width="110" align="right">
              <template #default="{ row }">
                <router-link :to="{ path: '/media', query: { libraryId: String(row.id) } }">
                  <el-button size="small" link type="primary">查看内容</el-button>
                </router-link>
              </template>
            </el-table-column>
            <el-table-column label="最后同步" width="150">
              <template #default="{ row }">
                <span class="ph-muted">{{ fromNow(row.lastSyncAt) }}</span>
              </template>
            </el-table-column>
          </el-table>
          <EmptyState v-else title="还没有媒体库记录" description="同步一次服务器后，会列出该服务器上的所有媒体库。" />
        </div>
      </section>
    </template>

    <ServerFormDialog
      v-model="dialogVisible"
      :server="editingServer"
      :types="adapterTypes"
      @saved="load"
    />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Collection,
  Connection,
  Delete,
  Edit,
  Files,
  Film,
  Link,
  Monitor,
  Plus,
  Refresh,
  Timer,
  VideoCamera,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import ServerFormDialog from '../components/ServerFormDialog.vue';
import { api } from '../api/index.js';
import { onServerEvent, useAppStore } from '../stores/app.js';
import { fromNow } from '../utils/format.js';

const app = useAppStore();
const router = useRouter();
const loading = ref(true);
const servers = ref([]);
const collections = ref([]);
const dialogVisible = ref(false);
const checkingAdd = ref(false);
const editingServer = ref(null);
const testingId = ref(null);
const syncingId = ref(null);
const adapterTypes = computed(() => app.meta?.adapters || [{ value: 'emby', label: 'Emby' }, { value: 'jellyfin', label: 'Jellyfin' }, { value: 'fnos', label: '飞牛影视' }]);

const TYPE_SHORT = { emby: 'Emby', jellyfin: 'JF', fnos: '飞牛' };

function typeShort(type) {
  return TYPE_SHORT[type] || type?.slice(0, 2).toUpperCase();
}

function statusLabel(status) {
  return { online: '在线', offline: '离线', unknown: '未检测' }[status] || status;
}

function collectionTypeLabel(type) {
  const map = {
    movies: '电影',
    tvshows: '电视剧',
    music: '音乐',
    books: '图书',
    photos: '照片',
    mixed: '混合',
    homevideos: '家庭视频',
    boxsets: '合集',
    livetv: '电视直播',
    playlists: '播放列表',
    others: '其他',
    audio: '音频',
  };
  if (!type) return '未标注';
  return map[type] || type;
}

async function load() {
  loading.value = true;
  try {
    await app.loadMeta();
    const [serverList, collectionList] = await Promise.all([api.servers.list(), api.collections.list()]);
    servers.value = serverList;
    collections.value = collectionList;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

async function openCreate() {
  if (checkingAdd.value) return;
  checkingAdd.value = true;
  let configured = false;
  try {
    const settings = await api.settings.list();
    const tmdbKey = (Array.isArray(settings) ? settings : []).find((item) => item.key === 'tmdb.apiKey');
    configured = Boolean(tmdbKey?.configured);
  } catch (error) {
    ElMessage.error(`读取系统设置失败：${error.message}`);
    checkingAdd.value = false;
    return;
  } finally {
    checkingAdd.value = false;
  }
  if (!configured) {
    try {
      await ElMessageBox.confirm(
        '尚未配置 TMDB API Key。媒体库同步后需要依靠 TMDB 匹配元数据、检测缺失剧集并自动追更，请先到「系统设置 → 元数据（TMDB）」填写 API Key 或 Read Access Token。',
        '请先配置 TMDB',
        {
          type: 'warning',
          confirmButtonText: '前往设置',
          cancelButtonText: '取消',
          closeOnPressEscape: false,
          closeOnClickModal: false,
        },
      );
    } catch {
      return;
    }
    router.push({ name: 'settings', query: { group: 'metadata' } });
    return;
  }
  editingServer.value = null;
  dialogVisible.value = true;
}

function openEdit(server) {
  editingServer.value = server;
  dialogVisible.value = true;
}

async function test(server) {
  testingId.value = server.id;
  try {
    const result = await api.servers.test(server.id);
    const libs = result.libraries?.length ?? 0;
    ElMessage.success(`连接成功：${result.serverName || '未知服务器'} ${result.version || ''}，${libs} 个媒体库，${result.latencyMs}ms`);
    await load();
  } catch (error) {
    ElMessage.error(`连接失败：${error.message}`);
    await load();
  } finally {
    testingId.value = null;
  }
}

async function sync(server) {
  syncingId.value = server.id;
  try {
    const result = await api.servers.sync(server.id);
    if (result.deduplicated) ElMessage.info('该服务器已有同步任务在执行');
    else ElMessage.success('同步任务已加入队列，可在任务中心查看进度');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    syncingId.value = null;
  }
}

async function remove(server) {
  try {
    await ElMessageBox.confirm(
      `删除「${server.name}」会移除它的媒体库与入库记录，但不会删除共享的影视元数据。是否继续？`,
      '删除媒体服务器',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' },
    );
  } catch {
    return;
  }
  try {
    await api.servers.remove(server.id);
    ElMessage.success('已删除');
    await load();
  } catch (error) {
    ElMessage.error(error.message);
  }
}

let unsubscribe = null;
onMounted(() => {
  load();
  unsubscribe = onServerEvent((type) => {
    if (type === 'server.updated' || type === 'library.synced' || type === 'server.deleted') load();
  });
});
onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe();
});
</script>

<style scoped>
.entry-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.entry-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--ph-border);
  background: var(--ph-panel-2);
  color: var(--ph-text-2);
  font-size: 14.5px;
  text-decoration: none;
  transition: all 0.15s ease;
}
.entry-chip:hover {
  border-color: var(--ph-accent);
  color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.add-server {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 180px;
  padding: 24px;
  border-style: dashed;
  border-width: 1.5px;
  border-color: var(--ph-border-strong);
  background: transparent;
  color: var(--ph-text-2);
  cursor: pointer;
  font-size: 15px;
  transition: all 0.16s ease;
}
.add-server:hover {
  border-color: var(--ph-accent);
  color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.add-title {
  font-weight: 600;
}
</style>
