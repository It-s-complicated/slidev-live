import type { DraftMessage, DraftSnapshot, PreviewState, Projection } from '../structured-poc/authoring-types.ts';

export class AcceptedState {
  snapshot: DraftSnapshot | undefined;
  projection: Projection = { revision: -1 };
  preview: PreviewState = 'starting';
  previewVersion = -1;
  private retiredEpochs = new Set<string>();

  apply(message: DraftMessage): boolean {
    const next = message.snapshot, current = this.snapshot;
    if (!next || this.retiredEpochs.has(next.epoch)) return false;
    // Preview IPC advances separately from document acceptance. Even a delayed
    // document snapshot can carry a newer preview restart acknowledgement.
    if (message.preview !== undefined && message.previewVersion !== undefined && message.previewVersion > this.previewVersion) {
      this.preview = message.preview;
      this.previewVersion = message.previewVersion;
    }
    if (current && (next.revision < current.revision || (next.epoch === current.epoch && next.sequence < current.sequence))) return false;
    if (current && current.epoch !== next.epoch) this.retiredEpochs.add(current.epoch);
    this.snapshot = next;
    if (message.projection && message.projection.revision >= this.projection.revision) this.projection = message.projection;
    return true;
  }
}
