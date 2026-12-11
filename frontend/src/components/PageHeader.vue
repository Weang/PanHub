<template>
  <div class="ph-page-head">
    <div>
      <h1 class="ph-page-title">{{ title }}</h1>
      <p v-if="description" class="ph-page-desc">{{ description }}</p>
    </div>
    <div class="ph-actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup>
defineProps({
  title: { type: String, required: true },
  description: { type: String, default: '' },
});
</script>
