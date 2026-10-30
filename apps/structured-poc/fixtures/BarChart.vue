<script setup lang="ts">
import { computed } from "vue";
const props = defineProps({ title: String, items: { type: Array, required: true } });
const maximum = computed(() => Math.max(0, ...props.items.map((item) => item.value)));
</script>

<template>
  <section class="structured-chart" :aria-label="title || 'Bar chart'">
    <h3>{{ title }}</h3>
    <p v-if="!items.length">No data yet.</p>
    <p v-else-if="maximum === 0">All values are zero.</p>
    <ul>
      <li v-for="(item, index) in items" :key="index">
        <div class="structured-chart-label">
          <span>{{ item.label }}</span
          ><strong>{{ item.value }}</strong>
        </div>
        <div class="structured-chart-track" aria-hidden="true">
          <div :style="{ width: maximum > 0 ? (item.value / maximum) * 100 + '%' : '0%' }" />
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.structured-chart {
  padding: 1rem;
  border: 1px solid currentColor;
  border-radius: 0.75rem;
}
.structured-chart h3 {
  margin: 0 0 0.8rem;
  font-size: 1.15em;
}
.structured-chart ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.structured-chart li {
  margin: 0.65rem 0;
}
.structured-chart-label {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  font-size: 0.85em;
}
.structured-chart-track {
  height: 0.55rem;
  background: #8883;
  border-radius: 0.3rem;
  overflow: hidden;
}
.structured-chart-track > div {
  height: 100%;
  background: #3b82f6;
}
</style>
