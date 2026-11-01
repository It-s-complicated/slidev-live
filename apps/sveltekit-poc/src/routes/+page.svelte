<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import '../app.css';
  import { Authoring } from '../lib/authoring.svelte.ts';
  import { watchDraft } from '../lib/authoring.remote.ts';
  import ContentEditor from '../lib/ContentEditor.svelte';
  import { COMPONENTS, LAYOUTS, THEMES, placementCounts } from '../../../structured-poc/catalogue.ts';
  import type { CommandRequest, Entry, Layout, LeaseResult, SourceResult } from '../../../structured-poc/authoring-types.ts';

  const a = new Authoring();
  const layoutNames = Object.keys(LAYOUTS) as Layout[];
  const componentNames = Object.keys(COMPONENTS) as (keyof typeof COMPONENTS)[];
  let live = $derived(a.owner ? watchDraft(a.owner.accessToken) : undefined);
  // Bridge the framework-owned resource into the shared lease/recovery state
  // machine. All transport lifetime/reconnect logic stays in query.live.
  $effect(() => {
    const data = live?.current, connected = live?.connected ?? false;
    untrack(() => a.observe(data, connected));
  });
  let deck = $derived(a.snapshot?.document);
  let slides = $derived(deck?.slides ?? []);
  let entries = $derived(Object.entries(deck?.entries ?? {}));
  let selectedSlideId = $state('slide-intro');
  let selectedEntryId = $state('');
  let target = $state('');
  let slide = $derived(slides.find(s => s.id === selectedSlideId) ?? slides[0]);
  let slideIndex = $derived(slides.findIndex(s => s.id === slide?.id));
  let layout = $derived(slide?.layout ?? deck?.defaultLayout ?? 'default');
  let counts = $derived(deck ? placementCounts(deck) : {});
  let acceptedValue = $derived(target.startsWith('notes:') ? slides.find(s => `notes:${s.id}` === target)?.notes : deck?.entries[target.slice(6)]);
  let destination = $state('');
  let previewUrl = $derived.by(() => {
    const url = new URL(`/${Math.max(0, slideIndex) + 1}`, window.location.href);
    url.port = '3051'; return url.href;
  });

  // Keep the title's original revision until the user explicitly rebases it.
  let pendingTitle = $state<string | undefined>();
  let titleRevision = $state(0);
  let currentTitle = $derived(pendingTitle ?? deck?.title ?? '');
  function editTitle(value: string) {
    if (pendingTitle === undefined) titleRevision = a.snapshot?.revision ?? 0;
    pendingTitle = value; persistTitle();
  }
  function persistTitle() {
    try {
      if (pendingTitle === undefined) sessionStorage.removeItem('sveltekit-poc:title');
      else sessionStorage.setItem('sveltekit-poc:title', JSON.stringify({ value: pendingTitle, revision: titleRevision }));
    } catch { a.error = 'Title recovery unavailable. Copy your pending title before leaving.'; }
  }
  async function saveTitle() {
    if (await a.command({ op: 'settings', settings: { title: currentTitle } }, titleRevision)) { pendingTitle = undefined; persistTitle(); }
  }
  onMount(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem('sveltekit-poc:title') || 'null');
      if (saved) { pendingTitle = saved.value; titleRevision = saved.revision; }
    } catch { a.error = 'Could not read retained title.'; }
    return a.mount();
  });
  function beforeUnload(event: BeforeUnloadEvent) {
    a.beforeUnload(event);
    if (pendingTitle !== undefined) { event.preventDefault(); event.returnValue = ''; }
  }
  const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
  const label = (entry?: Entry) => !entry ? 'Missing content' : entry.type === 'markdown' ? entry.text.slice(0, 70) || '(empty Markdown)' : `${COMPONENTS[entry.component].name}: ${entry.props.title}`;
  async function addSlide() {
    const slideId = id('slide');
    if (await a.command({ op: 'slide.insert', id: slideId })) selectedSlideId = slideId;
  }
  async function createEntry(component?: keyof typeof COMPONENTS) {
    const entryId = id('entry');
    let entry: Entry;
    if (component === 'bar-chart@1') entry = { type: 'component', component, props: structuredClone(COMPONENTS[component].defaults) };
    else if (component === 'link-card@1') entry = { type: 'component', component, props: structuredClone(COMPONENTS[component].defaults) };
    else entry = { type: 'markdown', text: '# New content' };
    if (await a.command({ op: 'entry.create', id: entryId, entry })) {
      selectedEntryId = entryId; target = `entry:${entryId}`; await a.acquire(target);
    }
  }
  function moveSlide(index: number, direction: -1 | 1) {
    void a.command({ op: 'slide.move', slideId: slides[index]!.id, beforeId: (direction < 0 ? slides[index - 1] : slides[index + 2])?.id ?? null });
  }
  function movePlacement(slot: string, index: number, direction: -1 | 1) {
    if (!slide) return;
    const rows = slide.slots[slot]!;
    void a.command({ op: 'placement.move', placementId: rows[index]!.id, slideId: slide.id, slot, beforeId: (direction < 0 ? rows[index - 1] : rows[index + 2])?.id ?? null });
  }
  function relocate(placementId: string) {
    const [slideId, slot] = destination.split('/');
    if (slideId && slot) void a.command({ op: 'placement.move', placementId, slideId, slot });
  }
  let source = $state.raw<SourceResult>();
  let proposal = $state(''), aiContext = $state(''), proposalBusy = $state(false);
  async function inspectSource() {
    try { source = await a.api('source'); }
    catch (failure) { a.error = failure instanceof Error ? failure.message : String(failure); }
  }
  function prepareContext() {
    aiContext = JSON.stringify({
      instruction: 'Propose ONE bounded {command,revision} for structure or {command,version} for entry.update/notes.update. Preserve original preconditions. Human review is required. No scripts, Vue, new components, or lease takeover.',
      snapshot: a.snapshot, catalogue: { themes: THEMES, layouts: LAYOUTS, components: COMPONENTS },
      commands: ['settings {settings}', 'slide.insert {id,beforeId?}', 'slide.delete {slideId}', 'slide.move {slideId,beforeId?}', 'slide.layout {slideId,layout:null|layout}', 'notes.update {slideId,notes}', 'entry.create {id,entry}', 'entry.duplicate {id,entryId}', 'entry.update {entryId,entry}', 'entry.delete {entryId}', 'placement.insert {id,entryId,slideId,slot,beforeId?}', 'placement.remove {placementId}', 'placement.move {placementId,slideId,slot,beforeId?}'],
    }, null, 2);
  }
  async function acceptProposal() {
    if (proposalBusy || !a.connected) return;
    proposalBusy = true;
    let lease: (LeaseResult & { target: string }) | undefined;
    try {
      const proposed = JSON.parse(proposal) as CommandRequest;
      const op = proposed.command?.op;
      if (op === 'entry.update' || op === 'notes.update') {
        const key = op === 'entry.update' ? `entry:${proposed.command.entryId}` : `notes:${proposed.command.slideId}`;
        if (a.buffers[key]?.dirty || a.buffers[key]?.token) throw new Error('Finish your manual edit before applying a proposal for this target.');
        lease = { target: key, ...await a.api('lease', { action: 'acquire', target: key }) };
      }
      const result = await a.api('command', { command: proposed.command, revision: proposed.revision, version: proposed.version, ...(lease ? { token: lease.token } : {}) });
      a.notice = `Proposal accepted at revision ${result.snapshot.revision}. Undo remains revision-checked.`;
    } catch (failure) { a.error = failure instanceof Error ? failure.message : String(failure); }
    finally {
      if (lease) await a.api('lease', { action: 'release', target: lease.target, token: lease.token }).catch(() => { a.error = 'Proposal outcome unchanged; lease release failed.'; });
      proposalBusy = false;
    }
  }
</script>

<svelte:head><title>{deck?.title || 'Presentation workspace'} · Slidev / SvelteKit</title></svelte:head>
<svelte:window onbeforeunload={beforeUnload} onpagehide={a.suspend} />
<header class="topbar">
  <div class="brand"><span class="brand-mark" aria-hidden="true">S.</span><div><p class="eyebrow">Slidev / SvelteKit lab</p><h1>{deck?.title || 'Presentation workspace'}</h1></div></div>
  <div class="status">
    <div class="session-status"><span class={['status-pill', { online: a.connected }]} role="status">{a.connected ? 'Live' : 'Connecting / read-only'}</span><span>{a.owner?.name || 'New editor session'}</span></div>
    <details class="sync-details"><summary>Sync details</summary><p>Accepted r{a.snapshot?.revision ?? '—'} · generated r{a.projection.revision} · preview server {a.preview}</p></details>
  </div>
</header>
{#if a.error || live?.error}<div role="alert" class="banner error">{a.error || live?.error?.message} <button onclick={() => { a.error = ''; void live?.reconnect(); }}>Reconnect / dismiss</button></div>{/if}
{#if a.notice}<div role="status" class="banner">{a.notice}</div>{/if}
{#if a.projection.error}<div role="alert" class="banner error">Saved draft is safe. Generation failed: {a.projection.error}. The writer retries automatically.</div>{/if}
{#if deck && a.snapshot}
  <main class="workspace">
    <aside class="panel library" aria-label="Slides and content library">
      <div class="panel-heading"><p class="eyebrow">01 / Library</p><h2>Organize your deck</h2><p class="muted">Choose a slide, then pick content to edit or reuse.</p></div>
      <details class="settings-disclosure" open={pendingTitle !== undefined}>
        <summary>Presentation settings</summary>
        <label>Title<input value={currentTitle} disabled={a.busy} oninput={event => editTitle(event.currentTarget.value)} /></label>
        <button disabled={!a.connected || a.busy || pendingTitle === undefined} onclick={saveTitle}>Save title</button>
        {#if pendingTitle !== undefined && titleRevision !== a.snapshot.revision}
          <div class="error"><p>Draft advanced. Accepted title: {deck.title}. Your title is retained above.</p>
            <button onclick={() => { titleRevision = a.snapshot!.revision; persistTitle(); }}>Keep my title against current revision</button>
            <button onclick={() => { pendingTitle = undefined; persistTitle(); }}>Use accepted title</button>
          </div>
        {/if}
        <label>Theme<select value={deck.theme} disabled={!a.connected || a.busy} onchange={event => a.command({ op: 'settings', settings: { theme: event.currentTarget.value as 'default' | 'seriph' } })}>
          {#each THEMES as theme (theme)}<option value={theme}>{theme}</option>{/each}
        </select></label>
        <label>Default layout<select value={deck.defaultLayout} disabled={!a.connected || a.busy} onchange={event => a.command({ op: 'settings', settings: { defaultLayout: event.currentTarget.value as Layout } })}>
          {#each layoutNames as name (name)}<option value={name}>{name}</option>{/each}
        </select></label>
        <p class="muted">Lost slots remove placements, never content. Themes are preinstalled.</p>
      </details>
      <section>
        <div class="section-heading"><h3>Slides <span class="count">{slides.length}</span></h3><button disabled={!a.connected || a.busy} onclick={addSlide}>+ Add slide</button></div>
        <ol class="slide-list">
          {#each slides as row, index (row.id)}
            <li class={{ selected: row.id === slide?.id }}>
              <button class="slide-select" aria-pressed={row.id === slide?.id} onclick={() => selectedSlideId = row.id}><span class="slide-number" aria-hidden="true">{index + 1}</span>Slide {index + 1}</button>
              <span class="reorder-actions"><button disabled={!a.connected || a.busy || index === 0} aria-label={`Move slide ${index + 1} up`} onclick={() => moveSlide(index, -1)}>↑</button><button disabled={!a.connected || a.busy || index === slides.length - 1} aria-label={`Move slide ${index + 1} down`} onclick={() => moveSlide(index, 1)}>↓</button></span>
            </li>
          {/each}
        </ol>
      </section>
      <section>
        <h3>Content library <span class="count">{entries.length}</span></h3><p class="muted">Reusable across slides. Select an entry to edit.</p>
        <div class="actions"><button disabled={!a.connected || a.busy} onclick={() => createEntry()}>New Markdown</button>{#each componentNames as name (name)}<button disabled={!a.connected || a.busy} onclick={() => createEntry(name)}>New {COMPONENTS[name].name}</button>{/each}</div>
        {#each entries as [entryId, entry] (entryId)}
          <article class={['entry-card', { selected: selectedEntryId === entryId }]}>
            <button class="entry-label" aria-pressed={selectedEntryId === entryId} onclick={() => { selectedEntryId = entryId; target = `entry:${entryId}`; }}>{label(entry)}</button>
            <div class="entry-meta"><span class="content-type">{entry.type === 'markdown' ? 'Markdown' : COMPONENTS[entry.component].name}</span><span>{counts[entryId] || 0} placement(s)</span></div>
            <p class="muted">{a.snapshot.leases[`entry:${entryId}`]?.owner.name || 'Available to edit'}</p>
            {#if selectedEntryId === entryId}<div class="actions">
              <button disabled={!a.connected || a.busy} onclick={() => a.command({ op: 'entry.duplicate', entryId, id: id('entry') })}>Duplicate</button>
              <button disabled={!a.connected || a.busy || !!counts[entryId]} onclick={() => { if (confirm('Permanently delete this unplaced entry and its data?')) void a.command({ op: 'entry.delete', entryId }); }}>Delete permanently</button>
            </div>{/if}
          </article>
        {/each}
      </section>
      {#if a.dirty}<section><h2>Retained local input</h2>{#each Object.values(a.buffers).filter(b => b.dirty || b.needsReview) as buffer (buffer.target)}<button onclick={() => target = buffer.target}>{buffer.target}</button>{/each}</section>{/if}
    </aside>
    <section class="authoring" aria-label="Slide composition and content editing">
      {#if slide}
        <section class="panel slide-composer">
          <div class="section-heading panel-heading"><div><p class="eyebrow">02 / Compose</p><h2>Slide {slideIndex + 1}</h2></div>
            <button disabled={!a.connected || a.busy || slides.length === 1} onclick={() => { if (confirm('Delete this slide and its notes? All content entries will be retained.')) void a.command({ op: 'slide.delete', slideId: slide!.id }); }}>Delete slide</button>
          </div>
          <label>Slide layout<select value={slide.layout ?? 'inherit'} disabled={!a.connected || a.busy} onchange={event => a.command({ op: 'slide.layout', slideId: slide!.id, layout: event.currentTarget.value === 'inherit' ? null : event.currentTarget.value as Layout })}>
            <option value="inherit">Use presentation default</option>{#each layoutNames as name (name)}<option value={name}>{name}</option>{/each}
          </select></label>
          <p class="muted">{layout} layout · Place library content in the slots below.</p>
          <details class="move-disclosure"><summary>Move content between slides</summary><label>Move destination<select bind:value={destination}><option value="">Choose slide / slot</option>
            {#each slides as row, index (row.id)}{#each LAYOUTS[row.layout ?? deck.defaultLayout] as slot (slot.name)}<option value={`${row.id}/${slot.name}`}>{index + 1} · {slot.label}</option>{/each}{/each}
          </select></label></details>
          {#each LAYOUTS[layout] as slot (slot.name)}
            {@const rows = slide.slots[slot.name] ?? []}
            <section class="slot">
              <div class="section-heading"><h3>{slot.label}</h3><button disabled={!a.connected || a.busy || !deck.entries[selectedEntryId]} onclick={() => a.command({ op: 'placement.insert', id: id('placement'), entryId: selectedEntryId, slideId: slide!.id, slot: slot.name })}>+ Reuse selected entry</button></div>
              {#if !rows.length}<p class="empty-slot">Nothing here yet. Select content in the library, then reuse it here.</p>{/if}
              {#each rows as placement, index (placement.id)}
                <article class="placement">
                  <button class="placement-label" onclick={() => { selectedEntryId = placement.entryId; target = `entry:${placement.entryId}`; }}>{label(deck.entries[placement.entryId])}</button>
                  <div class="actions">
                    <button disabled={!a.connected || a.busy || index === 0} aria-label={`Move placement ${index + 1} up`} onclick={() => movePlacement(slot.name, index, -1)}>↑</button>
                    <button disabled={!a.connected || a.busy || index === rows.length - 1} aria-label={`Move placement ${index + 1} down`} onclick={() => movePlacement(slot.name, index, 1)}>↓</button>
                    <button disabled={!a.connected || a.busy || !destination} onclick={() => relocate(placement.id)}>Move to destination</button>
                    <button disabled={!a.connected || a.busy} onclick={() => a.command({ op: 'placement.remove', placementId: placement.id })}>Unplace</button>
                  </div>
                </article>
              {/each}
            </section>
          {/each}
          <button onclick={() => target = `notes:${slide!.id}`}>Edit presenter notes</button>
        </section>
      {/if}
      {#if target}
        {#key target}<ContentEditor {target} accepted={acceptedValue} buffer={a.buffers[target]} connected={a.connected} lease={a.snapshot.leases[target]} count={counts[target.slice(6)] || 0}
          acquire={() => a.acquire(target)} change={value => a.change(target, value)} save={() => a.save(target)} finish={() => a.finish(target)} persist={a.persist} />{/key}
      {:else}<section class="panel editor-empty"><p class="eyebrow">Content editor</p><h2>Select content to begin</h2><p class="muted">Open an entry or slide slot, then choose Edit to acquire its lease.</p></section>{/if}
      <details class="panel utility-panel"><summary>Review & recovery</summary>
        <div class="actions"><button disabled={!a.connected || a.busy} onclick={() => a.command({ op: 'undo' })}>Undo last accepted change</button><button disabled={!a.connected} onclick={inspectSource}>Inspect generated source</button></div>
        <p class="muted">Undo refuses intervening edits or another session's lease. There is no redo or offline replay.</p>
        {#if source}<p class="muted">Source captured at accepted r{source.revision}.{a.snapshot.revision > source.revision ? ' Inspect again to refresh newer accepted content.' : ''}</p><textarea readonly rows="16" value={source.source} aria-label="Generated Slidev source"></textarea>{/if}
      </details>
      <details class="panel utility-panel"><summary>AI proposal interface</summary>
        <p class="muted">Give an AI this context, review its JSON command, then explicitly accept. No model is called by this app.</p>
        <button onclick={prepareContext}>Prepare current context</button>
        {#if aiContext}<textarea readonly rows="5" value={aiContext} aria-label="AI editing context"></textarea>{/if}
        <label>Proposed command with original revision / target version<textarea bind:value={proposal} rows="5" placeholder={'{"revision":0,"command":{"op":"settings","settings":{"title":"Review"}}}'}></textarea></label>
        <button disabled={!a.connected || proposalBusy || !proposal} onclick={acceptProposal}>Accept reviewed proposal</button>
      </details>
    </section>
    <aside class="panel preview" aria-label="Shared live preview">
      <div class="section-heading panel-heading"><div><p class="eyebrow">03 / Preview</p><h2>Your deck, live</h2></div><span class="preview-slide">Slide {slideIndex + 1} / {slides.length}</span></div>
      <p class="muted">A real Slidev preview, following your selected slide.</p>
      <div class="preview-stage">
        {#if a.preview === 'ready'}{#key a.previewVersion}<iframe src={previewUrl} title="Live Slidev preview"></iframe>{/key}
        {:else}<p role="status">Preview server {a.preview}. Accepted edits are safe.</p>{/if}
      </div>
      <div class="preview-footer"><span class="muted">Navigate in the preview to check other slides and overflow.</span><a href={previewUrl} target="_blank" rel="noopener">Open preview ↗</a></div>
      <p class="preview-note">Server readiness is not a per-browser render acknowledgement.</p>
    </aside>
  </main>
{:else}<p class="banner">Loading the authorized accepted draft… {a.error}</p>{/if}
