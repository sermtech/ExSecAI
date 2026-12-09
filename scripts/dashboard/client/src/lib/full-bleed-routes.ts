/**
 * The FULL-BLEED routes, the IDE and /files: each draws its own chrome edge to
 * edge under the header, so the shell gives them no padded content column
 * (Layout) and no floating chat pill (components/chat/chat-pill-model.ts).
 * One definition, so the two can never disagree about which pages these are.
 */
const FULL_BLEED_ROUTES = ['/ide', '/files'];

export function isFullBleedRoute(pathname: string): boolean {
  return FULL_BLEED_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}
