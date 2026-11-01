<script lang="ts">
  import type { EditValue, Lease, LinkProps } from '../../../structured-poc/authoring-types.ts';
  import type { ReactiveEditBuffer } from './edit-buffer.svelte.ts';

  let { target, accepted, buffer, connected, lease, count = 0, acquire, change, save, finish, persist }: {
    target: string; accepted?: EditValue; buffer?: ReactiveEditBuffer; connected: boolean; lease?: Lease; count?: number;
    acquire: () => void; change: (value: EditValue) => void; save: () => void; finish: () => void; persist: () => void;
  } = $props();
  let retained = $derived(buffer && (buffer.token || buffer.dirty || buffer.needsReview));
  let value = $derived(retained ? buffer?.value : accepted);
  let editable = $derived(connected && !!buffer?.editable);
  let notes = $derived(target.startsWith('notes:'));
  let chart = $derived(value && typeof value !== 'string' && value.type === 'component' && value.component === 'bar-chart@1' ? value : undefined);
  type ChartInput = Extract<EditValue, { component: 'bar-chart@1' }>;
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

  function patch(fields: Partial<LinkProps & ChartInput['props']>) {
    if (!value || typeof value === 'string' || value.type !== 'component') return;
    const updated = clone(value);
    Object.assign(updated.props, fields);
    change(updated);
  }
  function updateRow(index: number, field: 'label' | 'value', input: string) {
    if (!chart) return;
    const items = clone(chart.props.items), item = items[index];
    if (!item) return;
    if (field === 'label') item.label = input;
    else item.value = input === '' ? null : Number(input);
    patch({ items });
  }
  function moveRow(index: number, direction: -1 | 1) {
    if (!chart) return;
    const items = clone(chart.props.items), [item] = items.splice(index, 1);
    if (!item) return;
    items.splice(index + direction, 0, item); patch({ items });
  }
</script>

<section class="panel content-editor" aria-label="Content editor">
  <div class="section-heading panel-heading">
    <div><p class="eyebrow">Content editor</p><h2>{notes ? 'Presenter notes' : 'Edit content'}</h2></div>
    <span class={['editor-mode', { editing: editable }]}>{editable ? 'Editing' : 'Read-only'}</span>
  </div>
  {#if !notes}<p class="muted">{count} placement(s) · Changes appear everywhere this entry is used.</p>{/if}
  <p class="target-id">{target}</p>
  <p class="muted">{lease ? `Editing owner: ${lease.owner.name} · expires ${new Date(lease.expiresAt).toLocaleTimeString()}` : 'Available to edit. Acquire a lease to start making changes.'}</p>
  <div class="actions">
    <button disabled={!connected || !!buffer?.token || !!lease} onclick={acquire}>{buffer?.dirty || buffer?.needsReview ? 'Reacquire and compare' : 'Edit (acquire lease)'}</button>
    <button disabled={!editable || !buffer?.dirty || buffer?.saving} onclick={save}>Save now</button>
    <button disabled={!connected || !buffer?.token || buffer?.saving || buffer?.needsReview} onclick={finish}>Save & finish</button>
  </div>
  <p role="status" class="save-status">{buffer?.saving ? 'Saving…' : buffer?.dirty ? 'Unsaved input retained in this tab' : editable ? 'Saved · autosave after 750 ms' : 'Read-only live content'}</p>
  {#if buffer?.error}<p role="alert" class="error">{buffer.error}</p>{/if}
  {#if buffer?.needsReview && buffer.token}
    <div class="actions">
      <button onclick={() => { buffer?.chooseRetained(); persist(); }}>Use retained input</button>
      <button onclick={() => { buffer?.chooseAccepted(); persist(); }}>Use accepted content</button>
    </div>
  {/if}
  {#if value !== undefined}
    {#if typeof value === 'string' || value.type === 'markdown'}
      <label>{notes ? 'Notes' : 'Markdown'}
        <textarea value={typeof value === 'string' ? value : value.text} readonly={!editable} rows={notes ? 5 : 10}
          oninput={event => change(typeof value === 'string' ? event.currentTarget.value : { type: 'markdown', text: event.currentTarget.value })}></textarea>
      </label>
    {:else}
      <p><strong>{value.component}</strong></p>
      <label>Title<input value={value.props.title} readonly={!editable} oninput={event => patch({ title: event.currentTarget.value })} /></label>
      {#if value.component === 'link-card@1'}
        <label>HTTP(S) destination<input value={value.props.href} readonly={!editable} oninput={event => patch({ href: event.currentTarget.value })} /></label>
        <label>Description<textarea value={value.props.description || ''} readonly={!editable} oninput={event => patch({ description: event.currentTarget.value })}></textarea></label>
      {:else}
        <fieldset disabled={!editable}>
          <legend>Chart data (finite, non-negative values)</legend>
          {#each value.props.items as item, index (index)}
            <div class="data-row">
              <label>Label {index + 1}<input value={item.label} oninput={event => updateRow(index, 'label', event.currentTarget.value)} /></label>
              <label>Value {index + 1}<input type="number" min="0" step="any" value={item.value ?? ''} oninput={event => updateRow(index, 'value', event.currentTarget.value)} /></label>
              <button disabled={index === 0} aria-label={`Move data row ${index + 1} up`} onclick={() => moveRow(index, -1)}>↑</button>
              <button disabled={index === value.props.items.length - 1} aria-label={`Move data row ${index + 1} down`} onclick={() => moveRow(index, 1)}>↓</button>
              <button aria-label={`Remove data row ${index + 1}`} onclick={() => patch({ items: chart!.props.items.filter((_, i) => i !== index) })}>Remove</button>
            </div>
          {/each}
          <button onclick={() => patch({ items: [...chart!.props.items, { label: 'New item', value: 0 }] })}>Add data row</button>
        </fieldset>
      {/if}
    {/if}
  {/if}
  {#if buffer?.needsReview || (buffer?.dirty && !buffer.token)}
    <details><summary>Current accepted content — compare with retained input above</summary>
      <pre>{accepted === undefined ? 'Target was deleted. Copy retained work into a new entry.' : JSON.stringify(accepted, null, 2)}</pre>
    </details>
  {/if}
</section>
