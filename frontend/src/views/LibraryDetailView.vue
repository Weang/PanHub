<template>
  <div>
    <PageHeader :title="server?.name || '媒体库详情'" :description="server ? `${server.typeLabel} · ${server.baseUrl}` : '加载中…'">
      <template #actions>
        <el-button @click="$router.push('/libraries')">
          <el-icon><Back /></el-icon>
          <span>返回</span>
        </el-button>
        <el-button :loading="testing" @click="test">
          <el-icon><Link /></el-icon>
          <span>测试连接</span>
        </el-button>
        <el-button type="primary" :loading="syncing" @click="sync">
          <el-icon><Refresh /></el-icon>
          <span>同步此服务器</span>
        </el-button>
      </template>
    </PageHeader>

    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="6" animated />
    </div>

    <template v-else-if="server">
      <div class="ph-grid cols-2">
        <section class="ph-card pad">
          <div class="ph-row" style="margin-bottom: 12px">
            <span class="ph-dot" :class="server.status" />
            <strong>{{ statusLabel(server.status) }}</strong>
            <span class="ph-spacer" />
            <span class="ph-chip" :class="server.syncEnabled ? 'success' : ''">
              {{ server.syncEnabled ? `每 ${server.syncIntervalMinutes} 分钟自动同步` : '手动同步' }}
            </span>
          </div>

          <dl class="info-list">
            <div><dt>服务器名称</dt><dd>{{ server.serverName || '未获取' }}</dd></div>
            <div><dt>服务器版本</dt><dd>{{ server.serverVersion || '未知' }}</dd></div>
            <div><dt>API 路径</dt><dd class="ph-mono">{{ server.apiBasePath || '/' }}</dd></div>
            <template v-if="server.authMode === 'password'">
              <div><dt>影视账号</dt><dd>{{ server.username || '未配置' }}</dd></div>
              <div><dt>密码</dt><dd>{{ server.hasPassword ? '已保存（加密）' : '未配置' }}</dd></div>
              <div><dt>设备访问码</dt><dd>{{ server.accessCodeEnabled ? server.accessCodeMask : '未启用' }}</dd></div>
              <div><dt>外网播放地址</dt><dd>{{ server.playHost || '未配置' }}</dd></div>
              <div><dt>路径补全地址</dt><dd class="ph-mono">{{ server.jellyfinBaseUrl || '自动推导 / 未启用' }}</dd></div>
            </template>
            <template v-else>
              <div><dt>用户</dt><dd>{{ server.userId || '自动（管理员）' }}</dd></div>
              <div><dt>API Key</dt><dd class="ph-mono">{{ server.apiKeyMask || '未配置' }}</dd></div>
            </template>
            <div><dt>最后检测</dt><dd>{{ formatDateTime(server.lastCheckAt) }}</dd></div>
            <div><dt>最后同步</dt><dd>{{ formatDateTime(server.lastSyncAt) }}（{{ fromNow(server.lastSyncAt) }}）</dd></div>
          </dl>

          <div v-if="server.statusMessage" class="server-warning" style="margin-top: 14px">
            {{ server.statusMessage }}
          </div>
        </section>

        <section class="ph-card pad">
          <strong style="font-size: 16px">统计</strong>
          <div class="detail-stats" style="margin-top: 14px">
            <div class="detail-stat"><b>{{ server.counts.libraries }}</b><span>媒体库</span></div>
            <div class="detail-stat"><b>{{ server.counts.movies }}</b><span>电影</span></div>
            <div class="detail-stat"><b>{{ server.counts.series }}</b><span>电视剧</span></div>
            <div class="detail-stat"><b>{{ server.counts.files }}</b><span>文件</span></div>
          </div>

          <template v-if="server.compatibility">
            <div class="ph-divider" />
            <div class="ph-row" style="gap: 8px">
              <strong style="font-size: 15px">飞牛影视兼容性探测</strong>
              <span class="ph-chip" :class="server.compatibility.verified ? 'success' : 'warn'">
                {{ server.compatibility.verified ? '已验证' : '未验证' }}
              </span>
            </div>
            <div class="ph-muted" style="font-size: 14px; margin-top: 6px; line-height: 1.7">
              探测模式：{{ server.compatibility.mode }} · 认证方式：{{ server.compatibility.authStyle || '无' }}
            </div>
            <ul v-if="server.compatibility.warnings?.length" class="warn-list">
              <li v-for="item in server.compatibility.warnings" :key="item">{{ item }}</li>
            </ul>
            <el-collapse v-if="server.compatibility.endpoints?.length" style="margin-top: 8px">
              <el-collapse-item title="查看探测明细" name="1">
                <el-table :data="server.compatibility.endpoints" size="small">
                  <el-table-column prop="path" label="接口" min-width="180" />
                  <el-table-column prop="authStyle" label="认证" width="120" />
                  <el-table-column label="结果" width="80">
                    <template #default="{ row }">
                      <span class="ph-chip" :class="row.ok ? 'success' : 'danger'">{{ row.ok ? '可用' : '失败' }}</span>
                    </template>
                  </el-table-column>
                  <el-table-column prop="note" label="说明" min-width="160" />
                </el-table>
              </el-collapse-item>
            </el-collapse>
          </template>
        </section>
      </div>

      <section class="ph-card" style="margin-top: 18px">
        <div class="ph-card-head">
          <span class="ph-card-title">
            <el-icon><Collection /></el-icon>
            服务器上的媒体库
          </span>
          <span class="ph-muted" style="font-size: 14px">共 {{ libraries.length }} 个</span>
        </div>
        <div class="ph-card-body">
          <el-table v-if="libraries.length" :data="libraries" size="small">
            <el-table-column label="名称" min-width="180">
              <template #default="{ row }">
                <div style="font-weight: 600">{{ row.name }}</div>
                <div class="ph-muted ph-mono" style="font-size: 14px">{{ row.externalId }}</div>
              </template>
            </el-table-column>
            <el-table-column label="类型" width="110">
              <template #default="{ row }">
                <span class="ph-chip" :class="row.supported ? '' : 'warn'">{{ collectionTypeLabel(row.collectionType) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="itemCount" label="条目" width="90" align="right" />
            <el-table-column prop="movieFileCount" label="电影文件" width="100" align="right" />
            <el-table-column prop="seriesCount" label="剧集" width="90" align="right" />
            <el-table-column label="最后同步" width="160">
              <template #default="{ row }">
                <span class="ph-muted">{{ fromNow(row.lastSyncAt) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="110">
              <template #default="{ row }">
                <router-link :to="{ path: '/media', query: { libraryId: row.id } }">
                  <el-button size="small" text type="primary">查看内容</el-button>
                </router-link>
              </template>
            </el-table-column>
          </el-table>
          <EmptyState v-else title="没有媒体库" description="该服务器未返回媒体库，或首次探测尚未完成。可以点击右上角「测试连接」立即探测。" />
        </div>
      </section>
    </template>
  </div>
</template>

<script setup>
import { onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Back, Collection, Link, Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';
import { formatDateTime, fromNow } from '../utils/format.js';

const route = useRoute();
const loading = ref(true);
const server = ref(null);
const libraries = ref([]);
const testing = ref(false);
const syncing = ref(false);

function statusLabel(status) {
  return { online: '在线', offline: '离线', unknown: '未检测' }[status] || status;
}

function collectionTypeLabel(type) {
  const map = {
    movies: '电影',
    tvshows: '电视剧',
    music: '音乐',
    audio: '音频',
    books: '图书',
    mixed: '混合',
    photos: '照片',
    others: '其他',
  };
  if (!type) return '未标注';
  return map[type] || type;
}

async function load() {
  loading.value = true;
  try {
    const id = Number(route.params.id);
    const [detail, libs] = await Promise.all([api.servers.get(id), api.servers.libraries(id)]);
    server.value = detail;
    libraries.value = libs;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}

async function test() {
  testing.value = true;
  try {
    const result = await api.servers.test(server.value.id);
    ElMessage.success(`连接成功：${result.serverName || ''} ${result.version || ''}，${result.libraries?.length || 0} 个媒体库`);
    await load();
  } catch (error) {
    ElMessage.error(`连接失败：${error.message}`);
  } finally {
    testing.value = false;
  }
}

async function sync() {
  syncing.value = true;
  try {
    const result = await api.servers.sync(server.value.id);
    if (result.deduplicated) ElMessage.info('已有同步任务正在执行');
    else ElMessage.success('同步任务已入队');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    syncing.value = false;
  }
}

onMounted(load);
watch(() => route.params.id, load);
</script>

<style scoped>
.info-list {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 20px;
  margin: 0;
}
.info-list div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 0;
  border-bottom: 1px dashed var(--ph-border);
}
.info-list dt {
  font-size: 14.5px;
  color: var(--ph-text-3);
}
.info-list dd {
  margin: 0;
  font-size: 15px;
  word-break: break-all;
}
.server-warning {
  font-size: 14px;
  color: var(--ph-warn);
  background: var(--ph-warn-soft);
  border-radius: 8px;
  padding: 9px 12px;
  line-height: 1.6;
}
.warn-list {
  margin: 8px 0 0;
  padding-left: 16px;
  font-size: 14px;
  color: var(--ph-warn);
  line-height: 1.7;
}
</style>
