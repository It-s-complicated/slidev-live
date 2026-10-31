<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { COMPONENTS, LAYOUTS, THEMES } from "../catalogue.ts";
import type { AcceptedRowOf, CommandRequest, Entry, Layout, LeaseResult, SourceResult } from "../authoring-types.ts";
import { errorMessage } from "../errors.ts";
import { previewUrlFor } from "./preview-url.ts";
const layoutNames = Object.keys(LAYOUTS) as Layout[];
const slideLayoutItems: { label: string; value: Layout | 'inherit' }[] = [
  { label: 'Use presentation default', value: 'inherit' },
  ...layoutNames.map(value => ({ label: value, value })),
];
const a = useAuthoring();
const {
  settings,
  slides,
  entries,
  placements,
  snapshot,
  owner,
  connected,
  error,
  notice,
  projection,
  preview,
  previewVersion,
  busy,
  buffers,
} = a;
const selectedSlideId = ref("slide-intro"),
  selectedEntryId = ref(""),
  target = ref("");
const slide = computed(() => slides.value.find((row) => row.entityId === selectedSlideId.value));
const previewUrl = computed(() => previewUrlFor(window.location.href, (slide.value?.position ?? 0) + 1));
const deck = computed(() => settings.value[0]?.value);
useHead(() => ({
  title: `${deck.value?.title || "Presentation workspace"} · Slidev`,
  htmlAttrs: { lang: "en" },
}));
const layout = computed(() => slide.value?.value.layout ?? deck.value?.defaultLayout ?? "default");
const slots = computed(() => LAYOUTS[layout.value]);
const counts = computed(() =>
  Object.fromEntries(
    entries.value.map((entry) => [
      entry.entityId,
      placements.value.filter((p) => p.entryId === entry.entityId).length,
    ]),
  ),
);
const acceptedValue = computed(() =>
  target.value.startsWith("notes:")
    ? slides.value.find((row) => `notes:${row.entityId}` === target.value)?.value.notes
    : entries.value.find((row) => `entry:${row.entityId}` === target.value)?.value,
);
const activeBuffer = computed(() => buffers[target.value]);
const activeLease = computed(() => snapshot.value?.leases[target.value]);
const activeCount = computed(() => counts.value[target.value.slice(6)] || 0);
const currentTitle = ref(""),
  titleDirty = ref(false),
  titleRevision = ref(0);
const source = ref<SourceResult>(),
  proposal = ref(""),
  aiContext = ref(""),
  proposalBusy = ref(false);
const destination = ref("");
const destinations = computed(() =>
  slides.value.flatMap((row) =>
    LAYOUTS[row.value.layout ?? deck.value?.defaultLayout ?? 'default'].map((slot) => ({
      label: `${row.position + 1} · ${slot.label}`,
      value: `${row.entityId}/${slot.name}`,
    })),
  ),
);
watch(
  deck,
  (value) => {
    if (value && !titleDirty.value) currentTitle.value = value.title;
  },
  { immediate: true },
);
watch(slides, (value) => {
  if (!value.some((row) => row.entityId === selectedSlideId.value))
    selectedSlideId.value = value[0]?.entityId ?? '';
});
const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
function label(row: AcceptedRowOf<'entry'> | undefined) {
  if (!row) return "Loading content…";
  if (row.value.type === "markdown") return row.value.text.slice(0, 70) || "(empty Markdown)";
  return `${COMPONENTS[row.value.component].name}: ${row.value.props.title}`;
}
const slotPlacements = (name: string) =>
  placements.value.filter((row) => row.slideId === selectedSlideId.value && row.slot === name);
async function createEntry(component?: keyof typeof COMPONENTS) {
  const entryId = id("entry");
  let entry: Entry;
  if (component === 'bar-chart@1') entry = { type: 'component', component, props: structuredClone(COMPONENTS[component].defaults) };
  else if (component === 'link-card@1') entry = { type: 'component', component, props: structuredClone(COMPONENTS[component].defaults) };
  else entry = { type: 'markdown', text: '# New content' };
  if (await a.command({ op: "entry.create", id: entryId, entry })) {
    selectedEntryId.value = entryId;
    target.value = `entry:${entryId}`;
    await a.acquire(target.value);
  }
}
async function addSlide() {
  const slideId = id("slide");
  if (await a.command({ op: "slide.insert", id: slideId })) selectedSlideId.value = slideId;
}
async function moveSlide(index: number, direction: -1 | 1) {
  const row = slides.value[index],
    before = direction < 0 ? slides.value[index - 1] : slides.value[index + 2];
  if (!row) return;
  await a.command({ op: "slide.move", slideId: row.entityId, beforeId: before?.entityId ?? null });
}
async function movePlacement(rows: AcceptedRowOf<'placement'>[], index: number, direction: -1 | 1) {
  const row = rows[index];
  if (!row) return;
  await a.command({
    op: "placement.move",
    placementId: row.entityId,
    slideId: selectedSlideId.value,
    slot: row.slot,
    beforeId: (direction < 0 ? rows[index - 1] : rows[index + 2])?.entityId ?? null,
  });
}
async function relocate(placementId: string) {
  if (!destination.value) return;
  const [slideId, slot] = destination.value.split("/");
  if (!slideId || !slot) return;
  await a.command({ op: "placement.move", placementId, slideId, slot });
}
async function deleteEntry(entryId: string) {
  if (confirm("Permanently delete this unplaced entry? Its content and data will be removed."))
    await a.command({ op: "entry.delete", entryId });
}
async function deleteSlide() {
  if (confirm("Delete this slide and its presenter notes? All content entries will be retained."))
    await a.command({ op: "slide.delete", slideId: selectedSlideId.value });
}
function editTitle(value: string | number) {
  if (!snapshot.value) return;
  if (!titleDirty.value) titleRevision.value = snapshot.value.revision;
  currentTitle.value = String(value);
  titleDirty.value = true;
}
async function saveTitle() {
  const result = await a.command(
    { op: "settings", settings: { title: currentTitle.value } },
    titleRevision.value,
  );
  if (result) {
    titleDirty.value = false;
    currentTitle.value = snapshot.value?.document.title ?? result.snapshot.document.title;
  }
}
function protectTitle(event: BeforeUnloadEvent) {
  if (titleDirty.value) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onMounted(() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem("structured-poc:title") || "null");
    if (saved) {
      currentTitle.value = saved.value;
      titleRevision.value = saved.revision;
      titleDirty.value = true;
    }
  } catch {
    error.value = "Could not read retained presentation title.";
  }
  window.addEventListener("beforeunload", protectTitle);
});
onBeforeUnmount(() => window.removeEventListener("beforeunload", protectTitle));
watch([currentTitle, titleDirty, titleRevision], () => {
  try {
    if (titleDirty.value)
      sessionStorage.setItem(
        "structured-poc:title",
        JSON.stringify({ value: currentTitle.value, revision: titleRevision.value }),
      );
    else sessionStorage.removeItem("structured-poc:title");
  } catch {
    error.value = "Title recovery storage unavailable. Copy your pending title before leaving.";
  }
});
async function inspectSource() {
  try {
    source.value = await a.api("source");
  } catch (failure) {
    error.value = errorMessage(failure);
  }
}
function prepareContext() {
  aiContext.value = JSON.stringify(
    {
      instruction:
        "Propose ONE bounded command, never source files. Return {command,revision} for structure or {command,version} for entry.update/notes.update. The human reviews it; the app acquires a lease and never replaces your precondition. No scripts, Vue, new components, or active-lease takeover.",
      snapshot: snapshot.value,
      catalogue: { themes: THEMES, layouts: LAYOUTS, components: COMPONENTS },
      commands: [
        "settings {settings}",
        "slide.insert {id,beforeId?}",
        "slide.delete {slideId}",
        "slide.move {slideId,beforeId?}",
        "slide.layout {slideId,layout:null|layout}",
        "notes.update {slideId,notes}",
        "entry.create {id,entry}",
        "entry.duplicate {id,entryId}",
        "entry.update {entryId,entry}",
        "entry.delete {entryId}",
        "placement.insert {id,entryId,slideId,slot,beforeId?}",
        "placement.remove {placementId}",
        "placement.move {placementId,slideId,slot,beforeId?}",
      ],
    },
    null,
    2,
  );
}
async function acceptProposal() {
  if (proposalBusy.value || !connected.value) return;
  proposalBusy.value = true;
  let lease: (LeaseResult & { target: string }) | undefined;
  try {
    const proposed = JSON.parse(proposal.value) as CommandRequest,
      op = proposed.command?.op;
    if (op === "entry.update" || op === "notes.update") {
      const key =
        op === "entry.update"
          ? `entry:${proposed.command.entryId}`
          : `notes:${proposed.command.slideId}`;
      if (buffers[key]?.dirty || buffers[key]?.token)
        throw new Error("Finish your manual edit before applying a proposal for this target.");
      lease = { target: key, ...(await a.api("lease", { action: "acquire", target: key })) };
    }
    const result = await a.api("command", {
      command: proposed.command,
      revision: proposed.revision,
      version: proposed.version,
      ...(lease ? { token: lease.token } : {}),
    });
    notice.value = `Proposal accepted at revision ${result.snapshot.revision}. Undo remains revision-checked.`;
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    if (lease)
      await a
        .api("lease", { action: "release", target: lease.target, token: lease.token })
        .catch((failure) => {
          error.value = `Proposal outcome above is unchanged; lease release failed: ${errorMessage(failure)}`;
        });
    proposalBusy.value = false;
  }
}
</script>

<template>
  <UApp>
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">S.</span>
        <div>
          <p class="eyebrow">Slidev / Structured lab</p>
          <h1>{{ deck?.title || "Presentation workspace" }}</h1>
        </div>
      </div>
      <div class="status">
        <div class="session-status">
          <span class="status-pill" :class="{ online: connected }" role="status">
            {{ connected ? "Live" : "Connecting / read-only" }}
          </span>
          <span>{{ owner?.name || "New editor session" }}</span>
        </div>
        <details class="sync-details">
          <summary>Sync details</summary>
          <p>
            Accepted r{{ snapshot?.revision ?? "—" }} · generated r{{ projection?.revision ?? "—" }}
            · preview server {{ preview }}
          </p>
        </details>
      </div>
    </header>
    <div v-if="error" role="alert" class="banner error">
      {{ error }} <UButton size="xs" variant="outline" @click="error = ''">Dismiss</UButton>
    </div>
    <div v-if="notice" role="status" class="banner">{{ notice }}</div>
    <div v-if="projection?.error" role="alert" class="banner error">
      Saved draft is safe. Generation failed: {{ projection.error }}. The writer retries
      automatically.
    </div>
    <main v-if="deck && snapshot" class="workspace">
      <aside class="panel library" aria-label="Slides and content library">
        <div class="panel-heading">
          <p class="eyebrow">01 / Library</p>
          <h2>Organize your deck</h2>
          <p class="muted">Choose a slide, then pick content to edit or reuse.</p>
        </div>
        <details class="settings-disclosure" :open="titleDirty">
          <summary>Presentation settings</summary>
          <label
            >Title
            <UInput
              :model-value="currentTitle"
              class="wide"
              :disabled="busy"
              @update:model-value="editTitle"
          /></label>
          <UButton :disabled="!connected || busy || !titleDirty" @click="saveTitle"
            >Save title</UButton
          >
          <div v-if="titleDirty && titleRevision !== snapshot.revision" class="error">
            <p>Draft advanced. Accepted title: {{ deck.title }}. Your title is retained above.</p>
            <UButton size="xs" @click="titleRevision = snapshot.revision"
              >Keep my title against current revision</UButton
            ><UButton
              size="xs"
              variant="outline"
              @click="
                currentTitle = deck.title;
                titleDirty = false;
              "
              >Use accepted title</UButton
            >
          </div>
          <label
            >Theme
            <USelect
              :model-value="deck.theme"
              :items="THEMES"
              class="wide"
              :disabled="!connected || busy"
              @update:model-value="a.command({ op: 'settings', settings: { theme: $event } })"
          /></label>
          <label
            >Default layout
            <USelect
              :model-value="deck.defaultLayout"
              :items="layoutNames"
              class="wide"
              :disabled="!connected || busy"
              @update:model-value="
                a.command({ op: 'settings', settings: { defaultLayout: $event } })
              "
          /></label>
          <p class="muted">Lost slots remove placements, never content. Themes are preinstalled.</p>
        </details>
        <section>
          <div class="section-heading">
            <h3>Slides <span class="count">{{ slides.length }}</span></h3>
            <UButton size="xs" :disabled="!connected || busy" @click="addSlide">+ Add slide</UButton>
          </div>
          <ol class="slide-list">
            <li
              v-for="(row, index) in slides"
              :key="row.id"
              :class="{ selected: row.entityId === selectedSlideId }"
            >
              <UButton
                variant="ghost"
                class="slide-select"
                :aria-pressed="row.entityId === selectedSlideId"
                @click="selectedSlideId = row.entityId"
              >
                <span class="slide-number" aria-hidden="true">{{ index + 1 }}</span>
                Slide {{ index + 1 }}
              </UButton>
              <span class="reorder-actions"
                ><UButton
                  size="xs"
                  :disabled="!connected || busy || index === 0"
                  :aria-label="`Move slide ${index + 1} up`"
                  @click="moveSlide(index, -1)"
                  >↑</UButton
                >
                <UButton
                  size="xs"
                  :disabled="!connected || busy || index === slides.length - 1"
                  :aria-label="`Move slide ${index + 1} down`"
                  @click="moveSlide(index, 1)"
                  >↓</UButton
                ></span
              >
            </li>
          </ol>
        </section>
        <section>
          <h3>Content library <span class="count">{{ entries.length }}</span></h3>
          <p class="muted">Reusable across slides. Select an entry to open its editor.</p>
          <div class="actions">
            <UButton size="xs" :disabled="!connected || busy" @click="createEntry()"
              >New Markdown</UButton
            ><UButton
              v-for="(component, key) in COMPONENTS"
              :key="key"
              size="xs"
              :disabled="!connected || busy"
              @click="createEntry(key)"
              >New {{ component.name }}</UButton
            >
          </div>
          <article
            v-for="entry in entries"
            :key="entry.id"
            class="entry-card"
            :class="{ selected: selectedEntryId === entry.entityId }"
          >
            <UButton
              variant="link"
              class="entry-label"
              :aria-pressed="selectedEntryId === entry.entityId"
              @click="
                selectedEntryId = entry.entityId;
                target = `entry:${entry.entityId}`;
              "
              >{{ label(entry) }}</UButton
            >
            <div class="entry-meta">
              <span class="content-type">{{
                entry.value.type === 'markdown' ? 'Markdown' : COMPONENTS[entry.value.component].name
              }}</span>
              <span>{{ counts[entry.entityId] || 0 }} placement(s)</span>
              <span v-if="selectedEntryId === entry.entityId" class="selection-label">Selected</span>
            </div>
            <p class="muted">
              {{ snapshot.leases[`entry:${entry.entityId}`]?.owner.name || "Available to edit" }}
            </p>
            <div v-if="selectedEntryId === entry.entityId" class="actions">
              <UButton
                size="xs"
                variant="outline"
                :disabled="!connected || busy"
                @click="
                  a.command({ op: 'entry.duplicate', entryId: entry.entityId, id: id('entry') })
                "
                >Duplicate</UButton
              ><UButton
                size="xs"
                variant="ghost"
                :disabled="!connected || busy || !!counts[entry.entityId]"
                @click="deleteEntry(entry.entityId)"
                >Delete permanently</UButton
              >
            </div>
          </article>
        </section>
        <section v-if="Object.values(buffers).some((b) => b.dirty || b.needsReview)">
          <h2>Retained local input</h2>
          <UButton
            v-for="b in Object.values(buffers).filter((b) => b.dirty || b.needsReview)"
            :key="b.target"
            variant="link"
            @click="target = b.target"
            >{{ b.target }}</UButton
          >
        </section>
      </aside>
      <section class="authoring" aria-label="Slide composition and content editing">
        <section v-if="slide" class="panel slide-composer">
          <div class="section-heading panel-heading">
            <div>
              <p class="eyebrow">02 / Compose</p>
              <h2>Slide {{ slide.position + 1 }}</h2>
            </div>
            <UButton
              size="xs"
              variant="ghost"
              :disabled="!connected || busy || slides.length === 1"
              @click="deleteSlide"
              >Delete slide</UButton
            >
          </div>
          <label
            >Slide layout
            <USelect
              :model-value="slide.value.layout ?? 'inherit'"
              :items="slideLayoutItems"
              class="wide"
              :disabled="!connected || busy"
              @update:model-value="
                a.command({
                  op: 'slide.layout',
                  slideId: selectedSlideId,
                  layout: $event === 'inherit' ? null : $event,
                })
              "
          /></label>
          <p class="muted">
            {{ layout }} layout · Place library content in the slots below.
          </p>
          <details class="move-disclosure">
            <summary>Move content between slides</summary>
            <label
              >Move destination
              <USelect
                v-model="destination"
                :items="destinations"
                placeholder="Choose slide / slot"
                class="wide"
            /></label>
          </details>
          <section v-for="slot in slots" :key="slot.name" class="slot">
            <div class="section-heading">
              <h3>{{ slot.label }}</h3>
              <UButton
                size="xs"
                color="primary"
                variant="soft"
                :disabled="
                  !connected || busy || !entries.some((e) => e.entityId === selectedEntryId)
                "
                @click="
                  a.command({
                    op: 'placement.insert',
                    id: id('placement'),
                    entryId: selectedEntryId,
                    slideId: selectedSlideId,
                    slot: slot.name,
                  })
                "
                >+ Reuse selected entry</UButton
              >
            </div>
            <p v-if="!slotPlacements(slot.name).length" class="empty-slot">
              Nothing here yet. Select content in the library, then reuse it here.
            </p>
            <article v-for="(p, index) in slotPlacements(slot.name)" :key="p.id" class="placement">
              <UButton
                variant="link"
                class="placement-label"
                @click="
                  selectedEntryId = p.entryId;
                  target = `entry:${p.entryId}`;
                "
                >{{ label(entries.find((e) => e.entityId === p.entryId)) }}</UButton
              >
              <div class="actions">
                <UButton
                  size="xs"
                  :aria-label="`Move placement ${index + 1} up`"
                  :disabled="!connected || busy || index === 0"
                  @click="movePlacement(slotPlacements(slot.name), index, -1)"
                  >↑</UButton
                ><UButton
                  size="xs"
                  :aria-label="`Move placement ${index + 1} down`"
                  :disabled="!connected || busy || index === slotPlacements(slot.name).length - 1"
                  @click="movePlacement(slotPlacements(slot.name), index, 1)"
                  >↓</UButton
                ><UButton
                  size="xs"
                  variant="outline"
                  :disabled="!connected || busy || !destination"
                  @click="relocate(p.entityId)"
                  >Move to destination</UButton
                ><UButton
                  size="xs"
                  variant="outline"
                  :disabled="!connected || busy"
                  @click="a.command({ op: 'placement.remove', placementId: p.entityId })"
                  >Unplace</UButton
                >
              </div>
            </article>
          </section>
          <UButton variant="outline" @click="target = `notes:${selectedSlideId}`"
            >Edit presenter notes</UButton
          >
        </section>
        <ContentEditor
          v-if="target"
          :key="target"
          :target="target"
          :accepted="acceptedValue"
          :buffer="activeBuffer"
          :connected="connected"
          :lease="activeLease"
          :count="activeCount"
          @acquire="a.acquire(target)"
          @change="a.change(target, $event)"
          @save="a.save(target)"
          @finish="a.finish(target)"
          @persist="a.persist"
        />
        <section v-else class="panel editor-empty">
          <p class="eyebrow">Content editor</p>
          <h2>Select content to begin</h2>
          <p class="muted">
            Open an entry from the library or a slide slot, then choose Edit to acquire its lease.
          </p>
        </section>
        <details class="panel utility-panel">
          <summary>Review & recovery</summary>
          <div class="actions">
            <UButton :disabled="!connected || busy" @click="a.command({ op: 'undo' })"
              >Undo last accepted change</UButton
            ><UButton variant="outline" :disabled="!connected" @click="inspectSource"
              >Inspect generated source</UButton
            >
          </div>
          <p class="muted">
            Undo refuses intervening edits or another session's lease; there is no redo or offline
            replay.
          </p>
          <template v-if="source">
            <p role="status" class="muted">
              Source captured at accepted r{{ source.revision }}.
              <span v-if="snapshot.revision > source.revision">
                Newer accepted content is available (r{{ snapshot.revision }}). Inspect generated
                source again to refresh.
              </span>
            </p>
            <UTextarea
              :model-value="source.source"
              readonly
              :rows="16"
              class="wide"
              aria-label="Generated Slidev source"
            />
          </template>
        </details>
        <details class="panel utility-panel">
          <summary>AI proposal interface</summary>
          <p class="muted">
            Provider-neutral: give an AI this context, review its bounded JSON command here, then
            explicitly accept. No model is called by this local app.
          </p>
          <UButton variant="outline" @click="prepareContext">Prepare current context</UButton
          ><UTextarea
            v-if="aiContext"
            v-model="aiContext"
            readonly
            :rows="5"
            class="wide"
            aria-label="AI editing context"
          /><label
            >Proposed command with original revision / target version
            <UTextarea
              v-model="proposal"
              :rows="5"
              class="wide"
              placeholder='{"revision":0,"command":{"op":"settings","settings":{"title":"Review"}}}' /></label
          ><UButton
            color="primary"
            variant="solid"
            :disabled="!connected || proposalBusy || !proposal"
            @click="acceptProposal"
            >Accept reviewed proposal</UButton
          >
        </details>
      </section>
      <aside class="panel preview" aria-label="Shared live preview">
        <div class="section-heading panel-heading">
          <div>
            <p class="eyebrow">03 / Preview</p>
            <h2>Your deck, live</h2>
          </div>
          <span v-if="slide" class="preview-slide">
            Slide {{ slide.position + 1 }} / {{ slides.length }}
          </span>
        </div>
        <p class="muted">A real Slidev preview, following your selected slide.</p>
        <div class="preview-stage">
          <iframe
            v-if="preview === 'ready'"
            :key="previewVersion"
            :src="previewUrl"
            title="Live Slidev preview"
          />
          <p v-else role="status">Preview server {{ preview }}. Accepted edits are safe.</p>
        </div>
        <div class="preview-footer">
          <span class="muted">Navigate in the preview to check other slides and overflow.</span>
          <a :href="previewUrl" target="_blank" rel="noopener">Open preview ↗</a>
        </div>
        <p class="preview-note">Server readiness is not a per-browser render acknowledgement.</p>
      </aside>
    </main>
    <p v-else class="banner">Loading the authorized accepted draft… {{ error }}</p>
  </UApp>
</template>
