import { command, getRequestEvent, query } from '$app/server';
import * as v from 'valibot';
import { gateway } from './server/gateway.ts';

const capability = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/));

export const createEditor = command(() => gateway.session());
export const getSource = query(capability, (token) => gateway.source(token));

// The gateway authenticates the capability on every subscription and mutation,
// expires active streams, and never accepts an owner supplied by the browser.
export const watchDraft = query.live(capability, (token) => gateway.watch(token, getRequestEvent().request.signal));
export const mutateDraft = command(v.strictObject({
  accessToken: capability,
  kind: v.picklist(['command', 'lease']),
  // Bounded body parsing and full command/document validation remain at the
  // authority boundary, shared with the Nuxt PoC.
  body: v.unknown(),
}), ({ accessToken, kind, body }) => gateway.mutate(accessToken, kind, body));
