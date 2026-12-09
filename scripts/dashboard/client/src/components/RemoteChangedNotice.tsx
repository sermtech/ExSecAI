import ConflictBanner from './ConflictBanner';
import type { ExternalDraft } from '../hooks/useExternalDraft';

/**
 * Shown when the file changed on the server while the user had unsaved edits.
 *
 * The draft is never overwritten and the remote is never dropped -- the
 * collision is put in front of the user, who is the only one who knows which
 * is wanted. It matters most on files an agent writes to while a run is going:
 * a branch PRD gets its checkboxes ticked every iteration and guardrails.md is
 * appended to, so "your copy is stale" is routine there rather than exotic.
 */
export default function RemoteChangedNotice({
  draft,
  what = 'This file',
}: {
  draft: Pick<ExternalDraft, 'remoteChanged' | 'acceptRemote' | 'keepMine'>;
  /** Names the thing, e.g. "This PRD". */
  what?: string;
}) {
  if (!draft.remoteChanged) return null;
  return (
    <ConflictBanner
      className="mb-2 rounded-md border"
      message={`${what} changed on disk while you were editing. Your unsaved edits are still here.`}
      takeTheirs={{ label: 'Discard mine, load theirs', onClick: draft.acceptRemote }}
      keepMine={{ label: 'Keep mine', onClick: draft.keepMine }}
    />
  );
}
