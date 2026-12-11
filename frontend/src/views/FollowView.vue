<template>
  <div>
    <PageHeader title="自动追更" description="为每部在追的电视剧配置规则，定时检查新集并自动搜索、转存、整理与扫描。" />
    <div class="ph-card pad">
      <StagePlaceholder
        title="Follow Engine 自动追更"
        stage="P3"
        :icon="Refresh"
        description="自动追更是整条流水线的最后一环：依赖 TMDB 的播出信息、PanSou 的资源搜索、夸克转存，以及文件整理和媒体库扫描。在这些环节验证通过之前不会实现，避免产生「看起来成功」的假结果。"
        :planned="[
          '为每部剧创建追更规则（关键词、目标媒体库、目标网盘、最低分辨率、编码偏好、是否允许合集）',
          '定时检查最新播出集，与媒体库实际入库对比',
          '只对「已播出且缺失」的集执行搜索，过滤不符合规则的资源',
          '转存 → 整理 → 生成 STRM → 通知扫描 → 重新同步 → 确认入库',
          '记录已转存资源，避免重复转存同一条链接',
        ]"
        blocked-by="顺序为 P2（PanSou + 夸克 + 文件整理）→ P3（自动补集 / 追更）。当前阶段请先在「媒体库」中手动同步与核对数据。"
      />
    </div>
  </div>
</template>

<script setup>
import { Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StagePlaceholder from '../components/StagePlaceholder.vue';
</script>
