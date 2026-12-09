import { useState } from 'react';
import { BookmarkPlus, Check, AlertTriangle } from 'lucide-react';
import { saveKbNote, type KbProposal } from '../../lib/api/youtube';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Select } from '../ui/Field';

/**
 * The confirm step between a finished summary and a note on disk.
 *
 * It exists because the `kb` action used to write the instant it was clicked --
 * transcript only, no summary, straight into the ROOT of MEMORY/knowledge/,
 * which is how 102 loose notes came to sit beside 24 themed folders. The owner's
 * own prompt says not to save without being asked, and this is that ask.
 *
 * The theme is a SELECT over folders that already exist, never a text field.
 * Free text is what produced `youtube`, `youtube-content`, `yt-insights`,
 * `yt-intelligence`, `yt-transcripts` and `video-transcripts` as six separate
 * homes for the same thing; a new folder should be a deliberate act elsewhere,
 * not a side effect of summarising a video.
 */
export default function KbSaveCard({ proposal }: { proposal: KbProposal }) {
  const [theme, setTheme] = useState(proposal.theme || '');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);

  async function save(overwrite = false) {
    if (!theme) return;
    setState('saving');
    setMessage(null);
    try {
      const res = await saveKbNote({
        theme,
        url: proposal.url,
        videoId: proposal.videoId,
        title: proposal.title,
        author: proposal.author,
        summary: proposal.summary,
        transcript: proposal.transcript,
        overwrite,
      });
      setSavedPath(res.path);
      setState('saved');
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      setState('error');
      // A name clash is the one failure with an obvious next move, so it offers
      // the move instead of just reporting the status.
      setMessage(/already exists/i.test(text)
        ? 'A note with this name is already filed there.'
        : text);
    }
  }

  if (state === 'saved') {
    return (
      <div className="flex items-center gap-2 text-mini text-ok">
        <Icon icon={Check} size="xs" className="shrink-0" />
        <span className="truncate" title={savedPath || ''}>Filed under {theme}</span>
      </div>
    );
  }

  const clash = /already filed/i.test(message || '');

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {/* Width goes on a wrapper: the primitive owns its own w-full. */}
        <div className="min-w-0 flex-1">
          <Select
            value={theme}
            onChange={(e) => { setTheme(e.target.value); setState('idle'); setMessage(null); }}
            aria-label="Knowledge base theme"
          >
            <option value="">Choose a theme...</option>
            {proposal.themes.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </Select>
        </div>
        <Button
          size="sm"
          icon={BookmarkPlus}
          loading={state === 'saving'}
          onClick={() => save(false)}
          disabled={!theme}
          title={theme ? `Save to MEMORY/knowledge/${theme}/${proposal.filename}` : 'Choose a theme first'}
          className="shrink-0"
        >
          Save
        </Button>
      </div>

      {/* The name is shown, not editable: the server derives it, so an editable
          field here would be a promise the server does not keep. */}
      <div className="text-micro text-fg-muted font-mono truncate" title={proposal.filename}>
        {proposal.filename}
        {!proposal.summary && ' -- transcript only, the summary failed'}
      </div>

      {message && (
        <div className="flex items-center gap-1.5 text-micro text-warn">
          <Icon icon={AlertTriangle} size="xs" className="shrink-0" />
          <span className="truncate">{message}</span>
          {clash && (
            <button
              type="button"
              onClick={() => save(true)}
              className="active:opacity-70 underline shrink-0 hover:text-fg min-h-6 coarse:min-h-11"
            >
              Replace it
            </button>
          )}
        </div>
      )}
    </div>
  );
}
