<script setup lang="ts">
import { computed } from "vue";
import type { EditValue, Lease, LinkProps } from "../../authoring-types.ts";
import type { EditBuffer } from "../../edit-buffer.ts";
type ChartInput = Extract<EditValue, { component: 'bar-chart@1' }>;
const props = defineProps<{
  target: string;
  accepted?: EditValue;
  buffer?: EditBuffer;
  connected: boolean;
  lease?: Lease;
  count?: number;
}>();
const emit = defineEmits<{
  acquire: [];
  change: [value: EditValue];
  save: [];
  finish: [];
  persist: [];
}>();
const retained = computed(
  () => props.buffer && (props.buffer.token || props.buffer.dirty || props.buffer.needsReview),
);
const value = computed(() => (retained.value ? props.buffer?.value : props.accepted));
const editable = computed(() => props.connected && props.buffer?.editable);
const notes = computed(() => props.target.startsWith("notes:"));
const chart = computed(() => {
  const entry = value.value;
  return entry && typeof entry !== 'string' && entry.type === 'component' && entry.component === 'bar-chart@1' ? entry : undefined;
});
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
function patch(fields: Partial<LinkProps & ChartInput['props']>) {
  const entry = value.value;
  if (!entry || typeof entry === 'string' || entry.type !== 'component') return;
  const updated = clone(entry);
  Object.assign(updated.props, fields);
  emit("change", updated);
}
function updateRow(index: number, field: 'label' | 'value', input: string | number | null) {
  if (!chart.value) return;
  const items = clone(chart.value.props.items), item = items[index];
  if (!item) return;
  if (field === 'value') item.value = input === "" || input === null ? null : Number(input);
  else item.label = String(input ?? '');
  patch({ items });
}
function moveRow(index: number, direction: -1 | 1) {
  if (!chart.value) return;
  const items = clone(chart.value.props.items);
  const [item] = items.splice(index, 1);
  if (!item) return;
  items.splice(index + direction, 0, item);
  patch({ items });
}
function removeRow(index: number) {
  if (!chart.value) return;
  patch({ items: chart.value.props.items.filter((_, i) => i !== index) });
}
</script>

<template>
  <section class="panel content-editor" aria-label="Content editor">
    <div class="section-heading panel-heading">
      <div>
        <p class="eyebrow">Content editor</p>
        <h2>{{ notes ? "Presenter notes" : "Edit content" }}</h2>
      </div>
      <span class="editor-mode" :class="{ editing: editable }">
        {{ editable ? "Editing" : "Read-only" }}
      </span>
    </div>
    <p v-if="!notes" class="muted">
      {{ count || 0 }} placement(s) · Changes appear everywhere this entry is used.
    </p>
    <p class="target-id">{{ target }}</p>
    <p v-if="lease" class="muted">
      Editing owner: {{ lease.owner.name }} · expires
      {{ new Date(lease.expiresAt).toLocaleTimeString() }}
    </p>
    <p v-else class="muted">Available to edit. Acquire a lease to start making changes.</p>
    <div class="actions">
      <UButton
        color="primary"
        variant="solid"
        :disabled="!connected || !!buffer?.token || !!lease"
        @click="emit('acquire')"
      >{{ buffer?.dirty || buffer?.needsReview ? "Reacquire and compare" : "Edit (acquire lease)" }}</UButton>
      <UButton :disabled="!editable || !buffer?.dirty || buffer?.saving" @click="emit('save')"
        >Save now</UButton
      >
      <UButton
        :color="editable ? 'primary' : 'neutral'"
        :variant="editable ? 'solid' : 'outline'"
        :disabled="!buffer?.token || buffer?.saving || buffer?.needsReview"
        @click="emit('finish')"
        >Save & finish</UButton
      >
    </div>
    <p role="status" class="save-status">
      {{
        buffer?.saving
          ? "Saving…"
          : buffer?.dirty
            ? "Unsaved input retained in this tab"
            : editable
              ? "Saved · autosave after 750 ms"
              : "Read-only live content"
      }}
    </p>
    <p v-if="buffer?.error" role="alert" class="error">{{ buffer.error }}</p>
    <div v-if="buffer?.needsReview && buffer?.token" class="actions">
      <UButton
        @click="
          buffer.chooseRetained();
          emit('persist');
        "
        >Use retained input</UButton
      >
      <UButton
        variant="outline"
        @click="
          buffer.chooseAccepted();
          emit('persist');
        "
        >Use accepted content</UButton
      >
    </div>
    <template v-if="value !== undefined">
      <label v-if="typeof value === 'string' || value.type === 'markdown'"
        >{{ notes ? "Notes" : "Markdown" }}
        <UTextarea
          :model-value="typeof value === 'string' ? value : value.text"
          :readonly="!editable"
          :rows="notes ? 5 : 10"
          class="wide"
          @update:model-value="emit('change', typeof value === 'string' ? $event : { type: 'markdown', text: $event })"
        />
      </label>
      <template v-else>
        <p>
          <strong>{{ value.component }}</strong>
        </p>
        <label
          >Title
          <UInput
            class="wide"
            :model-value="value.props.title"
            :readonly="!editable"
            @update:model-value="patch({ title: String($event) })"
        /></label>
        <template v-if="value.component === 'link-card@1'">
          <label
            >HTTP(S) destination
            <UInput
              class="wide"
              :model-value="value.props.href"
              :readonly="!editable"
              @update:model-value="patch({ href: String($event) })"
          /></label>
          <label
            >Description
            <UTextarea
              class="wide"
              :model-value="value.props.description || ''"
              :readonly="!editable"
              @update:model-value="patch({ description: $event })"
          /></label>
        </template>
        <template v-else>
          <fieldset :disabled="!editable">
            <legend>Chart data (finite, non-negative values)</legend>
            <div v-for="(item, index) in value.props.items" :key="index" class="data-row">
              <label
                >Label {{ index + 1 }}
                <UInput
                  :model-value="item.label"
                  @update:model-value="updateRow(index, 'label', $event)"
              /></label>
              <label
                >Value {{ index + 1 }}
                <UInput
                  type="number"
                  min="0"
                  step="any"
                  :model-value="item.value"
                  @update:model-value="updateRow(index, 'value', $event)"
              /></label>
              <UButton
                :disabled="index === 0"
                :aria-label="`Move data row ${index + 1} up`"
                @click="moveRow(index, -1)"
                >↑</UButton
              >
              <UButton
                :disabled="index === value.props.items.length - 1"
                :aria-label="`Move data row ${index + 1} down`"
                @click="moveRow(index, 1)"
                >↓</UButton
              >
              <UButton
                variant="outline"
                :aria-label="`Remove data row ${index + 1}`"
                @click="removeRow(index)"
                >Remove</UButton
              >
            </div>
            <UButton
              @click="patch({ items: [...value.props.items, { label: 'New item', value: 0 }] })"
              >Add data row</UButton
            >
          </fieldset>
        </template>
      </template>
    </template>
    <details v-if="buffer?.needsReview || (buffer?.dirty && !buffer?.token)">
      <summary>Current accepted content — compare with retained input above</summary>
      <pre>{{
        accepted === undefined
          ? "Target was deleted. Copy your retained work into a new entry."
          : JSON.stringify(accepted, null, 2)
      }}</pre>
    </details>
  </section>
</template>
