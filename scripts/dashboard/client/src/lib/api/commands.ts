import type { Command, CommandStatus, CommandInput } from '../types';
import { fetchJSON, BASE, JSON_HEADERS } from './base';

const cmdUrl = (id: string, suffix = '') =>
  `${BASE}/commands/${encodeURIComponent(id)}${suffix}`;

export const fetchCommands = () => fetchJSON<CommandStatus[]>(`${BASE}/commands`);

export const startCommand = (id: string) =>
  fetchJSON<{ ok: boolean; pid: number }>(cmdUrl(id, '/start'), { method: 'POST' });

export const stopCommand = (id: string) =>
  fetchJSON<{ ok: boolean }>(cmdUrl(id, '/stop'), { method: 'POST' });

export const restartCommand = (id: string) =>
  fetchJSON<{ ok: boolean; pid: number }>(cmdUrl(id, '/restart'), { method: 'POST' });

export const createCommand = (def: CommandInput) =>
  fetchJSON<Command>(`${BASE}/commands`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(def),
  });

export const updateCommand = (id: string, def: CommandInput) =>
  fetchJSON<Command>(cmdUrl(id), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(def),
  });

export const deleteCommand = (id: string) =>
  fetchJSON<{ ok: boolean }>(cmdUrl(id), { method: 'DELETE' });
