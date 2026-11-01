import { EditBuffer } from '../../../structured-poc/edit-buffer.ts';
import type { BufferRecovery, EditValue } from '../../../structured-poc/authoring-types.ts';

// Keep the same lease/conflict/recovery state machine. Svelte does not proxy
// class instances, so its mutable fields explicitly opt into rune reactivity.
export class ReactiveEditBuffer extends EditBuffer {
  override value = $state<EditValue>();
  override base = $state<EditValue>();
  override accepted = $state<EditValue>();
  override version = $state<number>();
  override token = $state<string | null>(null);
  override epoch = $state<string | null>(null);
  override needsReview = $state(false);
  override error = $state('');
  override saving = $state(false);
  override changedAt = $state(0);
  override expiresAt = $state(0);

  constructor(target: string, recovery?: BufferRecovery) {
    super(target);
    const initial = new EditBuffer(target, recovery);
    // Base class fields create own data properties, which would shadow the
    // rune accessors on this subclass. Remove those before initializing them.
    for (const key of Object.keys(initial)) if (key !== 'target') Reflect.deleteProperty(this, key);
    Object.assign(this, initial);
  }
}
