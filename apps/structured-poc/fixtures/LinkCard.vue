<script setup lang="ts">
defineProps({ title: String, href: String, description: String });
</script>

<template>
  <a class="structured-link-card" :href="href">
    <span class="structured-link-heading">{{ title }} <span aria-hidden="true">↗</span></span>
    <span v-if="description" class="structured-link-description">{{ description }}</span>
  </a>
</template>

<style scoped>
.structured-link-card {
  display: block;
  border: 1px solid currentColor;
  border-radius: 0.75rem;
  padding: 1rem;
  margin: 0.75rem 0;
  color: inherit;
  text-decoration: none;
}
.structured-link-card:hover {
  background: #8881;
}
.structured-link-card:focus-visible {
  outline: 3px solid #3b82f6;
  outline-offset: 3px;
}
.structured-link-heading {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  font-weight: 600;
}
.structured-link-description {
  display: block;
  font-size: 0.8em;
  opacity: 0.8;
  margin-top: 0.4rem;
}
</style>
