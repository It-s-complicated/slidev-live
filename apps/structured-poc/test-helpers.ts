import assert from 'node:assert/strict';
import type { DraftDocument, EditValue } from './authoring-types.ts';
import type { SessionResponse } from './session.ts';

export function markdown(value: EditValue | undefined) {
  assert.ok(value && typeof value !== 'string' && value.type === 'markdown');
  return value;
}
export function chart(value: EditValue | undefined) {
  assert.ok(value && typeof value !== 'string' && value.type === 'component' && value.component === 'bar-chart@1');
  return value;
}
export function link(value: EditValue | undefined) {
  assert.ok(value && typeof value !== 'string' && value.type === 'component' && value.component === 'link-card@1');
  return value;
}
export function slide(document: DraftDocument, index: number) {
  const value = document.slides[index]; assert.ok(value); return value;
}
export function success(result: SessionResponse) {
  assert.ok(result.ok, JSON.stringify(result.body)); return result.body;
}
