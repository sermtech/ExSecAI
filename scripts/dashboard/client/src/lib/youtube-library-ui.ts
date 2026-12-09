export const PAGE_SIZES = [50, 100, 200] as const;

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(Math.max(1, page), pageCount(total, pageSize));
}

export function pageBounds(page: number, pageSize: number): { offset: number; limit: number } {
  return { offset: (page - 1) * pageSize, limit: pageSize };
}

export function playlistDisplayName(meta: { label?: string | null; title?: string | null; playlistId: string }): string {
  return meta.label || meta.title || meta.playlistId;
}
