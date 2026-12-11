<template>
  <div>
    <PageHeader title="缺失剧集" description="对比 TMDB 完整剧集清单与媒体服务器实际入库情况，找出已播出但缺失的集。">
      <template #actions>
        <el-button disabled>
          <el-icon><Search /></el-icon>
          <span>扫描缺失剧集</span>
        </el-button>
      </template>
    </PageHeader>

    <div class="ph-grid cols-4">
      <StatCard label="电视剧" :value="stats.series" foot="已同步的剧集条目" :icon="VideoCamera" />
      <StatCard label="季" :value="stats.seasons" foot="来自媒体服务器" :icon="Collection" />
      <StatCard label="已入库集" :value="stats.episodes" foot="服务器上实际存在的集" :icon="Film" />
      <StatCard label="缺失集" value="—" foot="需要 TMDB 完整剧集数据" :icon="QuestionFilled" tone="muted" />
    </div>

    <div class="ph-card pad" style="margin-top: 16px">
      <StagePlaceholder
        title="缺失剧集检测引擎"
        stage="P1"
        :icon="Warning"
        description="当前只能知道媒体服务器上「有哪些集」，无法知道「应该有多少集」。缺失检测必须以 TMDB 的季集清单作为基准，逐集比对播出状态与入库状态。"
        :planned="[
          '按 TMDB ID 匹配媒体库中的电视剧，未匹配的标记为「待确认匹配」',
          '拉取 TMDB 的完整季/集清单与播出日期',
          '区分「已播出且已入库 / 已播出但缺失 / 尚未播出 / 特别篇」',
          '以集号为单位高亮缺失，统计每部剧的入库完整度',
          '动漫支持绝对集数与季集数映射',
        ]"
        blocked-by="进入 P1 阶段后，需要先在系统设置中配置 TMDB API Key。在接入前，这里不会展示任何推测出来的缺失数量。"
      />
    </div>

    <div class="ph-card" style="margin-top: 16px">
      <div class="ph-card-head">
        <span class="ph-card-title">
          <el-icon><Collection /></el-icon>
          当前已同步的剧集清单
        </span>
        <span class="ph-muted" style="font-size: 12px">真实入库数据，可先用于核对</span>
      </div>
      <div class="ph-card-body">
        <el-table v-if="items.length" v-loading="loading" :data="items" size="small">
          <el-table-column label="电视剧" min-width="200">
            <template #default="{ row }">
              <div style="font-weight: 600">{{ row.title }}</div>
              <div class="ph-muted" style="font-size: 11.5px">{{ row.year || '年份未知' }}</div>
            </template>
          </el-table-column>
          <el-table-column label="季 / 集" width="130">
            <template #default="{ row }">{{ row.seasonCount }} 季 · {{ row.episodeCount }} 集</template>
          </el-table-column>
          <el-table-column label="服务器" width="100" align="right">
            <template #default="{ row }">{{ row.serverCount }} 台</template>
          </el-table-column>
          <el-table-column label="操作" width="100" align="right">
            <template #default="{ row }">
              <router-link :to="`/media/${row.id}`">
                <el-button size="small" text type="primary">查看季集</el-button>
              </router-link>
            </template>
          </el-table-column>
          <template #empty>
            <EmptyState title="还没有电视剧数据" description="先同步媒体服务器，再回到这里查看季集。" :icon="VideoCamera" />
          </template>
        </el-table>
        <EmptyState v-else title="还没有电视剧数据" description="先同步媒体服务器，再回到这里查看季集。" :icon="VideoCamera" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Collection,
  Film,
  QuestionFilled,
  Search,
  VideoCamera,
  Warning,
} from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import StagePlaceholder from '../components/StagePlaceholder.vue';
import EmptyState from '../components/EmptyState.vue';
import { api } from '../api/index.js';

const loading = ref(true);
const items = ref([]);
const stats = reactive({ series: 0, seasons: 0, episodes: 0 });

onMounted(async () => {
  try {
    const [dashboard, series] = await Promise.all([
      api.dashboard(),
      api.media.list({ type: 'series', pageSize: 50, sort: 'updated' }),
    ]);
    stats.series = dashboard.media.series;
    stats.seasons = dashboard.media.seasons;
    stats.episodes = dashboard.media.episodes;
    items.value = series.items;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
});
</script>
