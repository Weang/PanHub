<template>
  <div>
    <PageHeader title="资源搜索" description="接入 PanSou 搜索影视资源，按网盘类型、分辨率、集数范围筛选后转存。" />
    <div class="ph-card pad">
      <StagePlaceholder
        title="PanSou 资源搜索"
        stage="P2"
        :icon="Search"
        description="搜索能力完全依赖 PanSou。PanHub 不会内置任何资源站，只会调用用户自己配置的 PanSou 服务，并对无法确认的字段标注为「未知」。"
        :planned="[
          '关键词 / 影视名称搜索，按年份、网盘类型、分辨率、集数范围筛选',
          '搜索结果去重与分享链接有效性检查',
          '展示资源名称、网盘类型、提取码、大小、分辨率、集数范围、更新时间、匹配度',
          '手动选择 / 批量选择后创建转存任务',
          '无法识别的字段显示未知，不编造资源信息',
        ]"
        blocked-by="需要先在系统设置中填写 PanSou 服务地址（例如 http://192.168.1.10:8085），并确认容器间网络可达。"
      />
    </div>

    <div class="ph-card pad" style="margin-top: 14px">
      <strong style="font-size: 13px">当前进度</strong>
      <p class="ph-muted" style="font-size: 12.5px; line-height: 1.75; margin: 8px 0 0">
        P0 阶段专注媒体库接入与同步；资源搜索属于 P2。在接入前，这个页面不会返回任何搜索结果，也不会伪造数据。
        可以在系统设置中提前保存 PanSou 地址。
      </p>
      <div class="ph-row" style="margin-top: 12px">
        <router-link to="/settings">
          <el-button size="small">前往系统设置</el-button>
        </router-link>
      </div>
    </div>
  </div>
</template>

<script setup>
import { Search } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StagePlaceholder from '../components/StagePlaceholder.vue';
</script>
