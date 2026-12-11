<template>
  <router-view />
</template>

<script setup>
import { onMounted } from 'vue';
import { useAppStore } from './stores/app.js';

const app = useAppStore();

onMounted(() => {
  app.initTheme();
});
</script>
