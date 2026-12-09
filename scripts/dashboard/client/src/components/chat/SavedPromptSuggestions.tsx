import { useState } from 'react';
import { Link } from 'react-router-dom';
import { usePrompts } from '../../hooks/usePrompts';
import { pickPromptSuggestions } from '../../lib/prompt-suggestions';
import type { Prompt } from '../../lib/types';
import { TOUCH_HIT } from './touch';

const COUNT = 3;
const PREVIEW_CHARS = 200;

export interface SavedPromptSuggestionsProps {
  /** Gets the prompt's FULL text; the caller fills the composer and sends nothing. */
  onPick: (text: string) => void;
}

/**
 * A new chat's suggestions: three of the owner's saved prompts at random
 * (docs/plans/2026-10-28-chat-empty-state-saved-prompts.md). It picks ONCE,
 * the first time the prompts arrive, and never again while mounted, so a
 * refetch does not reshuffle the chips under a finger. The empty state
 * unmounts when the first message lands, so the next empty chat mounts a fresh
 * instance and picks again -- no chat key needed (General's tab key is constant).
 */
export default function SavedPromptSuggestions({ onPick }: SavedPromptSuggestionsProps) {
  const { data } = usePrompts();
  const [picked, setPicked] = useState<Prompt[] | null>(null);
  // Set state during render on first data (React's "adjust state when a prop
  // changes" pattern): no effect, so no frame with the wrong chips.
  if (picked === null && data) setPicked(pickPromptSuggestions(data, COUNT));
  if (!picked) return null;
  if (picked.length === 0) {
    return (
      <Link to="/prompts" className="text-cap text-fg-muted underline hover:text-fg-2 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]">
        Save prompts on the Prompts page
      </Link>
    );
  }
  return (
    <div className="flex flex-wrap gap-2 justify-center max-w-full">
      {picked.map((prompt) => (
        <button
          key={prompt.id}
          type="button"
          onClick={() => onPick(prompt.text)}
          title={prompt.text.slice(0, PREVIEW_CHARS)}
          className={`${TOUCH_HIT} max-w-[16rem] truncate px-3 py-1.5 rounded-full text-body text-fg-2 border border-line hover:bg-surface-2 hover:text-fg transition-press duration-100 active:scale-[0.97]`}
        >
          {prompt.title}
        </button>
      ))}
    </div>
  );
}
