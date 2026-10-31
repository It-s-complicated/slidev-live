export type Layout = 'default' | 'cover' | 'two-cols';
export interface ChartProps { title: string; items: { label: string; value: number }[] }
export interface LinkProps { title: string; href: string; description?: string }
export type Entry =
  | { type: 'markdown'; text: string }
  | { type: 'component'; component: 'bar-chart@1'; props: ChartProps }
  | { type: 'component'; component: 'link-card@1'; props: LinkProps };

export interface DeckSettings {
  title: string;
  theme: 'default' | 'seriph';
  defaultLayout: Layout;
}

export interface Placement { id: string; entryId: string }
export interface Slide {
  id: string;
  notes: string;
  layout?: Layout;
  slots: Record<string, Placement[]>;
}
export interface DraftDocument extends DeckSettings {
  schemaVersion: 1;
  entries: Record<string, Entry>;
  slides: Slide[];
}
export interface Editor { id: string; name: string }
export interface EditorSession extends Editor { accessToken: string }
export interface Lease { owner: Editor; expiresAt: number }
export interface DraftState {
  revision: number;
  document: DraftDocument;
  versions: Record<string, number>;
}
export interface DraftSnapshot extends DraftState {
  epoch: string;
  sequence: number;
  serverTime: number;
  leases: Record<string, Lease>;
}
export interface Projection { revision: number; error?: string | null }
export type PreviewState = 'starting' | 'ready' | 'error';
export interface DraftEnvelope {
  snapshot: DraftSnapshot;
  projection: Projection;
  preview: PreviewState;
  previewVersion: number;
}
// The first subscription frame may arrive before the authority has a snapshot.
export type DraftMessage = Partial<DraftEnvelope> & { unavailable?: boolean };

export type DraftCommand =
  | { op: 'settings'; settings: Partial<DeckSettings> }
  | { op: 'slide.insert'; id: string; beforeId?: string | null }
  | { op: 'slide.delete'; slideId: string }
  | { op: 'slide.move'; slideId: string; beforeId?: string | null }
  | { op: 'slide.layout'; slideId: string; layout: Layout | null }
  | { op: 'notes.update'; slideId: string; notes: string }
  | { op: 'entry.create'; id: string; entry: Entry }
  | { op: 'entry.duplicate'; id: string; entryId: string }
  | { op: 'entry.update'; entryId: string; entry: Exclude<EditValue, string> }
  | { op: 'entry.delete'; entryId: string }
  | { op: 'placement.insert'; id: string; entryId: string; slideId: string; slot: string; beforeId?: string | null }
  | { op: 'placement.remove'; placementId: string }
  | { op: 'placement.move'; placementId: string; slideId: string; slot: string; beforeId?: string | null }
  | { op: 'undo' };

export interface CommandRequest {
  command: DraftCommand;
  revision?: number;
  version?: number;
  token?: string;
}
export interface CommandResult extends DraftEnvelope {
  report?: MutationReport;
}
export type MutationReport = { removedPlacements: string[]; becameUnplaced: string[] } | { undo: true };
export interface SnapshotResult { snapshot: DraftSnapshot }
export interface AuthorityCommandResult extends SnapshotResult { report: MutationReport }
export interface AuthorityLeaseResult extends SnapshotResult { token: string; value: Entry | string; version: number }
export interface DraftStorage {
  load(): DraftState | undefined;
  save(state: DraftState, revision: number): boolean;
}
export type AcquireLeaseRequest = { action: 'acquire'; target: string };
export type RenewLeaseRequest = { action: 'renew'; target: string; token: string };
export type ReleaseLeaseRequest = { action: 'release'; target: string; token: string };
export interface LeaseResult extends DraftEnvelope {
  token: string;
  value: Entry | string;
  version: number;
}
export interface SourceResult { source: string; revision: number }
export interface BufferApi {
  (path: 'command', body: CommandRequest): Promise<SnapshotResult>;
  (path: 'lease', body: ReleaseLeaseRequest): Promise<SnapshotResult>;
}
export interface AuthoringApi extends BufferApi {
  (path: 'session', body: Record<string, never>): Promise<EditorSession>;
  (path: 'snapshot'): Promise<DraftEnvelope>;
  (path: 'source'): Promise<SourceResult>;
  (path: 'command', body: CommandRequest): Promise<CommandResult>;
  (path: 'lease', body: AcquireLeaseRequest | RenewLeaseRequest): Promise<LeaseResult>;
  (path: 'lease', body: ReleaseLeaseRequest): Promise<DraftEnvelope>;
}
export type ApiPath = 'session' | 'snapshot' | 'source' | 'command' | 'lease';
export type ApiRequest = Record<string, never> | CommandRequest | AcquireLeaseRequest | RenewLeaseRequest | ReleaseLeaseRequest;
export type ApiResult = EditorSession | SourceResult | DraftEnvelope | CommandResult | LeaseResult;

// Local chart input may contain an empty numeric cell until server validation.
type ChartEntry = Extract<Entry, { component: 'bar-chart@1' }>;
export type EditValue = Exclude<Entry, ChartEntry> | (Omit<ChartEntry, 'props'> & {
  props: { title: string; items: { label: string; value: number | null }[] };
}) | string;
export interface BufferRecovery {
  value?: EditValue;
  base?: EditValue;
  version?: number;
}

interface RowBase {
  id: string;
  position: number;
  entityId?: string;
  slideId?: string;
  slot?: string;
  entryId?: string;
}
export type AcceptedRow = RowBase & (
  | { kind: 'settings'; value: DeckSettings }
  | { kind: 'slide'; entityId: string; value: Pick<Slide, 'id' | 'notes' | 'layout'> }
  | { kind: 'entry'; entityId: string; value: Entry }
  | { kind: 'placement'; entityId: string; slideId: string; slot: string; entryId: string; value: Placement }
);
export type AcceptedRowOf<K extends AcceptedRow['kind']> = Extract<AcceptedRow, { kind: K }>;
