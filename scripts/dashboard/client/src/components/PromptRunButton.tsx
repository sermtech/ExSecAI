import type { MouseEvent, ReactNode } from 'react';
import { Check, ChevronDown, MessageSquare, MessageSquarePlus, Plus, SendHorizontal, Home } from 'lucide-react';
import { DropdownMenu } from './DropdownMenu';
import { useChatTrigger } from '../hooks/useChatTrigger';
import { usePromptRunTarget } from '../hooks/useSettings';
import { planPromptRun, targetLabel, type PromptRunTarget } from '../lib/prompt-run-target';
import { MENU_ITEM } from '../lib/status-ui';
import { Icon } from './ui/Icon';

interface PromptRunButtonProps {
  /** For the accessible names ("Run Standup in ..."). */
  promptTitle: string;
  /** Run in a target. A plan the panel cannot carry out is refused by the caller (useRunPrompt). */
  onRun: (target: PromptRunTarget) => void;
  /** Put the prompt in the main composer without sending. */
  onCompose: () => void;
  /** The project the prompt is bound to (id and display name): Run always goes there. */
  workspace?: string;
  workspaceName?: string;
}

const TARGETS: { target: PromptRunTarget; name: string; icon: ReactNode; hint?: string }[] = [
  { target: 'current', name: 'Current chat', icon: <MessageSquare className="w-3 h-3" /> },
  { target: 'general', name: 'General chat', icon: <Home className="w-3 h-3" /> },
  { target: 'new', name: 'New chat', icon: <MessageSquarePlus className="w-3 h-3" />, hint: 'Shift' },
];

const KBD = 'text-micro font-mono text-fg-muted border border-line rounded px-1 shrink-0';

/**
 * One half of the split button: 28px tall with a mouse, 44px on a finger. Neutral
 * (calm redesign): a list of prompts with an accent-filled Run on every row was a
 * column of green; the page's one accent fill is New.
 */
const HALF =
  "relative h-7 coarse:min-h-11 flex items-center justify-center text-fg-2 hover:text-fg hover:bg-surface-2 " +
  "transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent before:absolute before:content-['']";

/** Menu rows: 44px on a finger. */
const ROW = `${MENU_ITEM} flex items-center gap-2 coarse:min-h-11`;

/**
 * A saved prompt's Run control: a SPLIT BUTTON. The main half runs in the
 * remembered target (`prompt_run_target`) and its name says where that is right
 * now; the chevron opens the three targets plus Add to composer. A pick runs
 * there AND becomes the default, so the common case stays one click.
 * Shift+click = a new chat, Alt+click = Add to composer.
 */
export default function PromptRunButton({ promptTitle, onRun, onCompose, workspace, workspaceName }: PromptRunButtonProps) {
  const { destination } = useChatTrigger();
  const { target, setTarget } = usePromptRunTarget();
  const where = destination ? targetLabel(target, destination, workspace, workspaceName) : null;

  const onMainClick = (e: MouseEvent) => {
    if (e.altKey) onCompose();
    else onRun(e.shiftKey ? 'new' : target);
  };

  return (
    // No rounded overflow clip on the wrapper: WebKit hit-tests the rounded
    // shape, so a clipped corner belonged to the card, not the button. Each half
    // rounds itself and carries a square ::before (ui/AGENTS.md).
    <div className="inline-flex shrink-0">
      <button
        type="button"
        onClick={onMainClick}
        aria-label={where ? `Run ${promptTitle} in ${where}` : `Run ${promptTitle}`}
        title={`${where ? `Run in ${where}` : 'Run'}\nShift+click: new chat - Alt+click: add to composer`}
        className={`${HALF} rounded-l-md px-2 coarse:min-w-12 gap-1 text-body font-medium before:inset-0`}
      >
        <Icon icon={SendHorizontal} size="xs" className="text-fg-muted coarse:hidden" />
        Run
      </button>
      <DropdownMenu
        title="Run in"
        panelClassName="w-64"
        trigger={
          <button
            type="button"
            aria-label={`Choose where to run ${promptTitle}`}
            aria-haspopup="menu"
            className={`${HALF} rounded-r-md w-6 coarse:min-w-11 before:-inset-px`}
          >
            <Icon icon={ChevronDown} size="xs" />
          </button>
        }
      >
        {(close) => (
          <>
            <div className="px-3 pt-1 pb-1.5 text-cap font-medium text-fg-muted">Run in</div>
            {TARGETS.map((t) => {
              const plan = destination ? planPromptRun(t.target, destination, workspace) : null;
              const refused = plan?.kind === 'refuse' ? plan.reason : null;
              const detail = workspace ? `New chat in ${workspaceName ?? workspace}`
                : t.target === 'general' ? 'The main chat'
                : !destination ? null
                : t.target === 'new' ? `in ${destination.projectName}` : destination.label;
              return (
                <button
                  key={t.target}
                  type="button"
                  role="menuitemradio"
                  aria-checked={t.target === target}
                  disabled={!!refused}
                  title={refused ?? undefined}
                  onClick={() => { close(); setTarget(t.target); onRun(t.target); }}
                  className={`${ROW} disabled:opacity-40 disabled:pointer-events-none`}
                >
                  <span className="w-3 shrink-0 text-fg">
                    {t.target === target && <Check className="w-3 h-3" />}
                  </span>
                  <span className="shrink-0 text-fg-2">{t.icon}</span>
                  <span className="flex-1 min-w-0 flex flex-col">
                    <span className="text-fg">{t.name}</span>
                    {detail && <span className="text-micro text-fg-2 truncate">{detail}</span>}
                  </span>
                  {t.hint && <kbd className={KBD}>{t.hint}</kbd>}
                </button>
              );
            })}
            <div role="separator" className="my-1 border-t border-line" />
            <button
              type="button"
              onClick={() => { close(); onCompose(); }}
              className={ROW}
            >
              <span className="w-3 shrink-0" />
              <Plus className="w-3 h-3 shrink-0 text-fg-2" />
              <span className="flex-1">Add to composer</span>
              <kbd className={KBD}>Alt</kbd>
            </button>
          </>
        )}
      </DropdownMenu>
    </div>
  );
}
