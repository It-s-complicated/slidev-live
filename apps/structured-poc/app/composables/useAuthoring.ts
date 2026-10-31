import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import type { ComputedRef } from "vue";
import { eq, useLiveQuery } from "@tanstack/vue-db";
import { createAcceptedCollection } from "../../sync.ts";
import { EditBuffer } from "../../edit-buffer.ts";
import { errorMessage } from "../../errors.ts";
import type {
  AcceptedRow,
  AcceptedRowOf,
  AcquireLeaseRequest,
  ApiPath,
  ApiRequest,
  ApiResult,
  BufferRecovery,
  CommandRequest,
  CommandResult,
  DraftCommand,
  DraftEnvelope,
  DraftMessage,
  DraftSnapshot,
  EditorSession,
  EditValue,
  LeaseResult,
  PreviewState,
  Projection,
  ReleaseLeaseRequest,
  RenewLeaseRequest,
  SourceResult,
} from "../../authoring-types.ts";

export function useAuthoring() {
  const accepted = createAcceptedCollection();
  function view<K extends AcceptedRow["kind"]>(kind: K) {
    const query = useLiveQuery((q) =>
      q
        .from({ row: accepted.collection })
        .where(({ row }) => eq<AcceptedRow["kind"]>(row.kind, kind))
        .orderBy(({ row }) => row.position)
        .select(({ row }) => row),
    );
    // The query filters by kind, but SQL expressions do not narrow TypeScript unions.
    const data: ComputedRef<AcceptedRow[]> = query.data;
    return data as ComputedRef<AcceptedRowOf<K>[]>;
  }
  const settings = view("settings"),
    slides = view("slide"),
    entries = view("entry"),
    placements = view("placement");
  const snapshot = shallowRef<DraftSnapshot>(),
    owner = ref<EditorSession>(),
    connected = ref(false),
    error = ref(""),
    notice = ref("");
  const projection = ref<Projection>({ revision: -1 }),
    preview = ref<PreviewState>("starting"),
    previewVersion = ref(-1),
    busy = ref(false),
    buffers = reactive<Record<string, EditBuffer>>({});
  let stopped = false,
    renewing = false;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const recoveryKey = "structured-poc:recovery";
  function persist() {
    const work = Object.fromEntries(
      Object.entries(buffers)
        .map(([key, buffer]) => [key, buffer.recovery()])
        .filter(([, value]) => value),
    );
    try {
      sessionStorage.setItem(recoveryKey, JSON.stringify(work));
    } catch {
      error.value = "Browser recovery storage unavailable. Copy your unsaved input before leaving.";
    }
  }
  function receive(message: DraftMessage) {
    if (stopped) return;
    if (message.unavailable) {
      disconnect("Authority unavailable. Input retained; reacquire after reconnect.");
      return;
    }
    const s = message.snapshot;
    if (!s) return;
    connected.value = true;
    // Preview IPC advances independently of accepted snapshots and delayed command responses.
    if (
      message.previewVersion !== undefined &&
      message.preview !== undefined &&
      message.previewVersion > previewVersion.value
    ) {
      preview.value = message.preview;
      previewVersion.value = message.previewVersion;
    }
    const applied = accepted.apply(s);
    if (
      !applied &&
      snapshot.value &&
      (s.revision < snapshot.value.revision ||
        s.epoch !== snapshot.value.epoch ||
        s.sequence < snapshot.value.sequence)
    )
      return;
    if (applied) {
      snapshot.value = s;
      if (owner.value)
        for (const buffer of Object.values(buffers)) buffer.observe(s, owner.value.id);
      persist();
    }
    if (message.projection) projection.value = message.projection;
  }
  function disconnect(message: string) {
    connected.value = false;
    for (const buffer of Object.values(buffers)) if (buffer.token) buffer.lose(message);
    persist();
  }
  function api(path: "session", body: Record<string, never>): Promise<EditorSession>;
  function api(path: "snapshot"): Promise<DraftEnvelope>;
  function api(path: "source"): Promise<SourceResult>;
  function api(path: "command", body: CommandRequest): Promise<CommandResult>;
  function api(path: "lease", body: AcquireLeaseRequest | RenewLeaseRequest): Promise<LeaseResult>;
  function api(path: "lease", body: ReleaseLeaseRequest): Promise<DraftEnvelope>;
  async function api(path: ApiPath, body?: ApiRequest): Promise<ApiResult> {
    const response = await fetch(`/api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(owner.value ? { Authorization: `Bearer ${owner.value.accessToken}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    // Response shapes are defined by the local gateway; JSON is the untyped boundary.
    const result = (await response.json()) as ApiResult & { error?: string };
    if (!response.ok)
      throw Object.assign(new Error(result.error || "Request rejected"), {
        status: response.status,
      });
    if ("snapshot" in result) receive(result);
    return result;
  }
  async function connect() {
    try {
      owner.value = await api("session", {});
    } catch (failure) {
      error.value = errorMessage(failure);
      return;
    }
    while (!stopped) {
      try {
        controller = new AbortController();
        const response = await fetch("/api/events", {
          headers: { Authorization: `Bearer ${owner.value.accessToken}` },
          signal: controller.signal,
        });
        if (!response.ok || !response.body)
          throw new Error("Subscription rejected. Copy work and reload if your session expired.");
        const reader = response.body.getReader(),
          decoder = new TextDecoder();
        let pending = "";
        while (!stopped) {
          const chunk = await reader.read();
          if (chunk.done) break;
          pending += decoder.decode(chunk.value, { stream: true });
          let index;
          while ((index = pending.indexOf("\n\n")) >= 0) {
            const frame = pending.slice(0, index);
            pending = pending.slice(index + 2);
            if (frame.startsWith("data: ")) receive(JSON.parse(frame.slice(6)));
          }
        }
        if (!stopped)
          disconnect("Disconnected. Input retained; reconnecting. Reacquire before saving.");
      } catch (failure) {
        if (!stopped) {
          error.value = errorMessage(failure);
          disconnect("Connection lost. Input retained; reacquire and compare after reconnect.");
        }
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  async function command(command: DraftCommand, revision = snapshot.value?.revision) {
    if (!connected.value || busy.value || revision === undefined) return;
    busy.value = true;
    error.value = "";
    notice.value = "";
    try {
      const result = await api("command", { command, revision });
      const report = result.report;
      notice.value =
        report && "removedPlacements" in report && report.removedPlacements.length
          ? `Removed ${report.removedPlacements.length} placement(s). Newly unplaced entries: ${report.becameUnplaced.join(", ") || "none"}. All content was retained.`
          : `Accepted revision ${result.snapshot.revision}.`;
      return result;
    } catch (failure) {
      error.value = errorMessage(failure);
    } finally {
      busy.value = false;
    }
  }
  async function acquire(target: string) {
    if (!connected.value) return;
    if (!buffers[target]) buffers[target] = new EditBuffer(target);
    const buffer = buffers[target];
    if (buffer.token) return;
    try {
      buffer.acquire(await api("lease", { action: "acquire", target }));
    } catch (failure) {
      buffer.error = errorMessage(failure);
    }
    persist();
  }
  async function save(target: string) {
    await buffers[target]?.save(api);
    persist();
  }
  async function finish(target: string) {
    const buffer = buffers[target];
    if (!buffer || buffer.saving) return;
    await save(target);
    if (buffer.dirty || buffer.needsReview || !buffer.token) return;
    try {
      await api("lease", { action: "release", target, token: buffer.token });
      buffer.token = null;
      buffer.error = "";
    } catch (failure) {
      buffer.lose(errorMessage(failure));
    }
    persist();
  }
  function change(target: string, value: EditValue) {
    const buffer = buffers[target];
    if (!connected.value || !buffer?.editable) return;
    buffer.change(value);
    persist();
  }
  const dirty = computed(() =>
    Object.values(buffers).some((buffer) => buffer.dirty || buffer.needsReview),
  );
  function beforeUnload(event: BeforeUnloadEvent) {
    if (dirty.value) {
      event.preventDefault();
      event.returnValue = "";
    }
  }
  function releaseOnPageHide() {
    if (!owner.value) return;
    for (const buffer of Object.values(buffers)) {
      if (!buffer.token) continue;
      fetch("/api/lease", {
        method: "POST",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${owner.value.accessToken}`,
        },
        body: JSON.stringify({ action: "release", target: buffer.target, token: buffer.token }),
      }).catch(() => {});
      buffer.lose("Tab suspended. Reacquire and compare retained input before saving.");
    }
    persist();
  }
  onMounted(() => {
    try {
      const recovery = JSON.parse(sessionStorage.getItem(recoveryKey) || "{}") as Record<
        string,
        BufferRecovery
      >;
      for (const [key, work] of Object.entries(recovery)) buffers[key] = new EditBuffer(key, work);
    } catch {
      error.value =
        "Could not read recovery storage. Do not clear browser storage if it contains important input.";
    }
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", releaseOnPageHide);
    connect();
    timer = setInterval(async () => {
      const now = Date.now();
      for (const buffer of Object.values(buffers)) {
        if (buffer.token && buffer.expiresAt <= now)
          buffer.lose("Lease expired. Reacquire and compare your retained input.");
        if (
          connected.value &&
          buffer.editable &&
          buffer.dirty &&
          !buffer.error &&
          now - buffer.changedAt >= 750
        )
          save(buffer.target);
      }
      if (renewing || !connected.value) return;
      renewing = true;
      try {
        for (const buffer of Object.values(buffers)) {
          if (!buffer.token || buffer.expiresAt - now > 10000) continue;
          const token = buffer.token;
          try {
            const result = await api("lease", { action: "renew", target: buffer.target, token });
            const lease = result.snapshot.leases[buffer.target];
            if (buffer.token === token && lease)
              buffer.expiresAt = Date.now() + lease.expiresAt - result.snapshot.serverTime;
          } catch (failure) {
            buffer.lose(errorMessage(failure));
          }
        }
      } finally {
        renewing = false;
        persist();
      }
    }, 250);
  });
  onBeforeUnmount(() => {
    stopped = true;
    clearInterval(timer);
    controller?.abort();
    persist();
    window.removeEventListener("beforeunload", beforeUnload);
    window.removeEventListener("pagehide", releaseOnPageHide);
    for (const buffer of Object.values(buffers))
      if (buffer.token)
        api("lease", { action: "release", target: buffer.target, token: buffer.token }).catch(
          () => {},
        );
    accepted.collection.cleanup();
  });
  return {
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
    dirty,
    api,
    command,
    acquire,
    save,
    finish,
    change,
    persist,
  };
}
