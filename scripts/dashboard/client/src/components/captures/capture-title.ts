/**
 * What a capture row is called (LIBB-10). The device name used to stand in for
 * a missing title, so a list of phone recordings read "iPhone" eight times; the
 * device belongs in the meta line, and an untitled capture is named by WHEN it
 * started, short and ASCII: "Capture - Oct 25, 10:02" (local time, 24-hour).
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Oct 25, 10:02" in local time. Hand-built so no locale can put a non-ASCII space in it. */
export function shortWhen(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hh}:${mm}`;
}

/** The user's own title when there is one, else "Capture - <short when>". */
export function captureTitle(row: { title?: string | null; startedAtMs: number }): string {
  return row.title?.trim() || `Capture - ${shortWhen(row.startedAtMs)}`;
}
