import type {
  CapabilityDescription, CardRecord, InvokeCapabilityInput, InvokeCapabilityResult,
} from '../types';
import { fetchJSON, idUrl, BASE, JSON_HEADERS } from './base';

/**
 * `/api/capabilities` (server: routes/system/capabilities.js; contract:
 * docs/plans/2026-09-28-chat-capabilities.md 6.2). The confirm / cancel /
 * started answers are not read: the caller re-reads the card through
 * `getCard`, the one place a card's state comes from.
 */
const cardUrl = (cardId: string, suffix = '') => idUrl('capabilities/cards', cardId, suffix);
const post = <T>(url: string, body?: unknown) =>
  fetchJSON<T>(url, { method: 'POST', headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined });

export const listCapabilities = () =>
  fetchJSON<{ capabilities: CapabilityDescription[] }>(`${BASE}/capabilities`);

export const invokeCapability = (input: InvokeCapabilityInput) =>
  post<InvokeCapabilityResult>(`${BASE}/capabilities/invoke`, input);

export const getCard = (cardId: string) => fetchJSON<CardRecord>(cardUrl(cardId));

/** Runs the stored action; the card becomes `job`. 409 when it is not pending. */
export const confirmCard = (cardId: string) => post<unknown>(cardUrl(cardId, '/confirm'));

/** 409 when it is not pending. */
export const cancelCard = (cardId: string) => post<unknown>(cardUrl(cardId, '/cancel'));

/** A client-action card records the job it started (capture id / live-assist session id). */
export const cardStarted = (cardId: string, jobId: string) =>
  post<unknown>(cardUrl(cardId, '/started'), { jobId });
