import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';

import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';
import { icmProblem, postIcmSection, type IcmProblem } from '../../lib/api/icm';

/**
 * Edits one ICM section (a step's FLOW.md or PROJECT.md section, or a library
 * piece's body) in `MarkdownEditor` and saves it through `POST /api/icm/section`.
 * The sha sent is the one the editor OPENED with, changed only by Reload theirs:
 * the `sha` prop follows every refetch, so sending it would let stale text
 * overwrite a change made since. A 409 says "changed on disk" and offers
 * Reload theirs beside the unsaved text; a 422 lists the validation errors. Both
 * keep the text.
 */
export default function IcmSectionEditor({ label, initial, path, target, sha, shared, onSaved, onCancel, reloadTheirs }: {
  label: string;
  initial: string;
  path: string;
  target: string;
  /** The file's sha when the editor opens; later values are ignored. */
  sha: string;
  /** A write into the skill repo (a kit's FLOW.md, a library piece): sent as `shared: true`, which the server requires. */
  shared?: boolean;
  /** Re-inspect and close; called after a successful write. */
  onSaved: () => Promise<unknown> | void;
  onCancel: () => void;
  /** Re-read the file and answer this section's text and the file's sha as they now are on disk. */
  reloadTheirs: () => Promise<{ text: string; sha: string }>;
}) {
  const [text, setText] = useState(initial);
  const [base, setBase] = useState(initial);
  const [expectSha, setExpectSha] = useState(sha);
  const [problem, setProblem] = useState<IcmProblem | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await postIcmSection({ path, target, text, expectSha, ...(shared ? { shared: true } : {}) });
      setProblem(null);
      setBase(text);
      await onSaved();
      return true;
    } catch (err) {
      setProblem(icmProblem(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reload = async () => {
    try {
      const theirs = await reloadTheirs();
      setText(theirs.text);
      setBase(theirs.text);
      setExpectSha(theirs.sha);
      setProblem(null);
    } catch (err) {
      setProblem({ kind: 'error', message: (err as Error).message });
    }
  };

  return (
    <div className="flex flex-col gap-2" aria-label={`Editing ${label}`}>
      {problem?.kind === 'conflict' && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded border border-warn p-2 text-cap text-warn">
          <AlertTriangle className="h-3.5 w-3.5" />
          <span>Changed on disk since you opened it. Your text is kept below.</span>
          <Button size="sm" onClick={() => void reload()}>Reload theirs</Button>
        </div>
      )}
      {problem?.kind === 'invalid' && (
        <div role="alert" className="rounded border border-err p-2 text-cap text-err">
          <p>Not saved, the flow would be invalid:</p>
          <ul className="list-disc pl-5">{problem.errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      {problem?.kind === 'error' && <p role="alert" className="text-cap text-err">{problem.message}</p>}
      <MarkdownEditor content={text} onChange={setText} onSave={save} dirty={text !== base} hideToolbarSave height={320} modeKey="icm-section" />
      <div className="flex gap-2">
        <Button variant="primary" size="sm" disabled={busy || text === base} onClick={() => void save()}>Save</Button>
        <Button size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
