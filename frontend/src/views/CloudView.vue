<template>
  <div>
    <PageHeader title="网盘管理" description="接入夸克网盘，解析分享链接、转存文件并管理目录。" />
    <div class="ph-card pad">
      <StagePlaceholder
        title="夸克网盘接入"
        stage="P2"
        :icon="Cloudy"
        description="夸克网盘没有稳定的公开接口，PanHub 会把夸克相关调用封装在独立的 Quark Adapter 中，并明确标注接口风险，不假设某个非官方接口永久可用。"
        :planned="[
          '账户配置与登录态管理（Cookie 加密存储，不写日志）',
          '网盘目录浏览、创建文件夹、重命名、移动、删除（删除需二次确认）',
          '分享链接解析与文件列表获取',
          '转存任务、失败重试与转存记录',
          '所有网盘操作统一通过 CloudStorage 接口调用',
        ]"
        blocked-by="接入前需要你先确认夸克登录态的有效获取方式。凭据会使用本地 AES-256-GCM 加密后存入数据库，日志中不会出现 Cookie。"
      />
    </div>
  </div>
</template>

<script setup>
import { Cloudy } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import StagePlaceholder from '../components/StagePlaceholder.vue';
</script>
