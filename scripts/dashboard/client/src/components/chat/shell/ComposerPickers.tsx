import { ChevronDown, Gauge } from 'lucide-react';
import ModelPicker from '../../ModelPicker';
import ClaudeCodeModelInput from '../../ClaudeCodeModelInput';
import ChatFactoryMenu from '../ChatFactoryMenu';
import { DropdownMenu } from '../../DropdownMenu';
import { MENU_ROW } from '../../ui/OverflowMenu';
import { TOUCH_HIT } from '../touch';
import type { ModelInfo, ChatFactoryConfig } from '../../../lib/types';
import type { ChatSurfaceCaps } from '../../../lib/chat-surface-model';
import type { ChatBackendName } from '../../../hooks/useChatSocket';

/** A borderless picker in the composer toolbar: 32px with a mouse, 44px on a finger. */
const PICKER_BTN = `${TOUCH_HIT} inline-flex items-center gap-1 h-8 px-2 rounded-md text-cap font-medium text-fg-2 hover:bg-surface hover:text-fg whitespace-nowrap transition-colors active:opacity-70`;

const BACKENDS: { id: ChatBackendName; label: string; short: string; phone: string; title: string }[] = [
  { id: 'pi', label: 'pi', short: 'pi', phone: 'pi', title: 'Pi backend (in-process)' },
  { id: 'claude-code', label: 'Claude Code', short: 'Claude Code', phone: 'Claude', title: 'Claude Code backend (local subscription session)' },
];

const SEP = ' \u00b7 ';

/** A menu section heading ("Harness", "Model"): 12px, muted, sentence case. */
const MENU_LABEL = 'px-3 pt-1.5 pb-1 text-cap font-semibold text-fg-muted';

export interface ComposerPickersProps {
  caps: ChatSurfaceCaps;
  isMobile: boolean;
  backend: ChatBackendName;
  onBackendChange: (backend: ChatBackendName) => void;
  fastOverride?: boolean | null;
  fastGlobal?: boolean;
  onCycleFast?: () => void;
  chatModel: string | null;
  /** What a pi chat with no model of its own runs on (`GET /api/chat/default-models`):
   *  a spec, null when nothing is configured anywhere, undefined while not known. */
  defaultModelSpec?: string | null;
  models: ModelInfo[];
  onChangeModel: (spec: string | null) => void;
  factoryConfig?: ChatFactoryConfig | null;
  onFactoryConfigChange?: (config: ChatFactoryConfig | null) => void;
}

/**
 * ONE harness+model picker in the composer toolbar (calm redesign D11, mock
 * chat.html "pi / DeepSeek V4", a middle dot between), plus Factory and Fast inline while the
 * composer is wide. The picker used to be two buttons (harness, then model from
 * 26rem), so a docked composer showed the harness and hid the model; now the
 * model is one click away at any width (CHAT-20, CHAT-28).
 *
 * Its menu: a Harness switch (pi | Claude Code; it stays open so the model can
 * be picked next), the Model list (`ModelPicker inline`, the list the phone
 * sheet draws; Claude Code takes a typed model) and the Fast mode row. Factory
 * stays its own control (inline when wide, and in the header kebab): it is a
 * menu of its own, and a menu inside this one would be a second floating layer.
 * On a finger DropdownMenu opens this as a bottom sheet with the same rows, so a
 * phone gets the same picker; the button there names the harness short ("pi",
 * "Claude") and the model or "Default" (chat UX F: it used to name only the
 * model, so Pi could not be told from Claude without opening the sheet). The header kebab keeps every one of
 * these controls, and both call the same handlers.
 */
export default function ComposerPickers({
  caps, isMobile, backend, onBackendChange, fastOverride, fastGlobal, onCycleFast,
  chatModel, defaultModelSpec, models, onChangeModel, factoryConfig, onFactoryConfigChange,
}: ComposerPickersProps) {
  const current = BACKENDS.find((b) => b.id === backend) ?? BACKENDS[0];
  const claudeCode = backend === 'claude-code';
  const fastEffective = fastOverride === null || fastOverride === undefined ? !!fastGlobal : fastOverride;
  // The word says which of the three states this is; whether Auto is
  // currently on shows in the filled icon (and the title says it in full).
  const fastState = fastOverride === null || fastOverride === undefined
    ? 'auto'
    : fastOverride ? 'on' : 'off';
  const fastTitle = fastOverride === null || fastOverride === undefined
    ? `Fast mode: Auto (following global: ${fastGlobal ? 'On' : 'Off'}). Click to force On.`
    : fastOverride
      ? 'Fast mode: On for this chat. Click to force Off.'
      : 'Fast mode: Off for this chat. Click to reset to Auto.';
  const fastLabel = `Fast mode: ${fastState}${fastOverride == null ? ` (${fastGlobal ? 'on' : 'off'})` : ''}`;

  // What the button names (chat UX F): the pinned model; else what "default"
  // resolves to -- pi's from the server ("Default (DeepSeek V4)"), Claude Code's
  // its own built-in one, which nothing here can name ("Claude Code default").
  // A phone keeps it short: the harness and "Default" (or the pinned model).
  const nameOf = (spec: string) => models.find((m) => `${m.provider}/${m.id}` === spec)?.name ?? spec;
  const modelName = chatModel
    ? (claudeCode ? chatModel : nameOf(chatModel))
    : claudeCode
      ? 'Claude Code default'
      : defaultModelSpec === undefined
        ? 'Default'
        : defaultModelSpec === null ? 'No default model' : `Default (${nameOf(defaultModelSpec)})`;
  const shownName = isMobile && !chatModel ? 'Default' : modelName;
  // "Claude Code default" already names the harness; the desktop button does not repeat it.
  const harnessShown = isMobile ? current.phone : (claudeCode && !chatModel ? null : current.short);

  return (
    // `contents`: each picker is its own item in the composer toolbar's wrapping
    // row, so a narrow (docked) panel wraps them one by one, not as a block.
    <div className="contents">
      <DropdownMenu
        title="Harness and model"
        panelClassName="w-80"
        trigger={
          <button
            type="button"
            aria-haspopup="menu"
            aria-label={`Harness and model: ${current.short}, ${modelName}`}
            title="Harness and model"
            className={`${PICKER_BTN} min-w-0 max-w-[16rem]`}
          >
            <span className="truncate">
              {harnessShown && (<>{harnessShown}<span className="text-fg-muted">{SEP}</span></>)}
              {shownName}
            </span>
            <ChevronDown className="w-3 h-3 shrink-0 text-fg-muted" />
          </button>
        }
      >
        {(close) => (
          <div className="py-1">
            <div className={MENU_LABEL}>Harness</div>
            <div className="px-2 pb-2">
              <div className="flex gap-0.5 p-0.5 rounded-md border border-line">
                {BACKENDS.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={backend === b.id}
                    title={b.title}
                    onClick={() => { if (backend !== b.id) onBackendChange(b.id); }}
                    className={`${TOUCH_HIT} flex-1 h-7 rounded text-cap font-medium transition-colors active:opacity-70 ${
                      backend === b.id ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:text-fg'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>
            <div className={MENU_LABEL}>Model</div>
            {claudeCode ? (
              <div className="px-3 pb-2">
                <ClaudeCodeModelInput value={chatModel} onChange={onChangeModel} compact />
              </div>
            ) : (
              // The list scrolls under its own search box; DropdownMenu bounds
              // the menu itself to the room the viewport has.
              <div className="px-2 pb-1 flex flex-col max-h-72 min-h-0">
                <ModelPicker
                  value={chatModel}
                  onChange={(spec) => { onChangeModel(spec); close(); }}
                  models={models}
                  placeholder="Default model"
                  defaultSpec={defaultModelSpec}
                  inline
                />
              </div>
            )}
            {caps.fast && (
              <>
                <div role="separator" className="my-1 h-px bg-line" />
                <button
                  type="button"
                  title={fastTitle}
                  aria-label={fastLabel}
                  onClick={() => onCycleFast?.()}
                  className={`${MENU_ROW} text-fg`}
                >
                  <Gauge className={`w-4 h-4 shrink-0 ${fastEffective ? 'text-fg' : 'text-fg-muted'}`} />
                  <span className="truncate">Fast mode</span>
                  <span className="ml-auto pl-2 text-fg-muted">{fastState}</span>
                </button>
              </>
            )}
          </div>
        )}
      </DropdownMenu>

      {/* By the composer's own width: factory and Fast inline from ~30rem.
          Below that Fast is in the picker's menu and both are in the header's
          kebab. A phone keeps to "+", the picker, the mic and send. */}
      {!isMobile && (
      <div className="hidden @[30rem]:contents">
      {caps.factory && (
        <ChatFactoryMenu
          config={factoryConfig ?? null}
          onConfigChange={onFactoryConfigChange ?? (() => {})}
          inComposer
        />
      )}

      {caps.fast && (
        <button
          type="button"
          onClick={() => onCycleFast?.()}
          title={fastTitle}
          aria-label={fastLabel}
          className={`${PICKER_BTN} ${fastEffective ? 'text-fg' : ''}`}
        >
          <Gauge className={`w-3.5 h-3.5 ${fastEffective ? 'text-fg' : 'text-fg-muted'}`} />
          Fast
          <span className="text-mini font-normal text-fg-muted">{fastState}</span>
        </button>
      )}
      </div>
      )}
    </div>
  );
}
