import BottomSheet from '../../ui/BottomSheet';
import ModelPicker from '../../ModelPicker';
import ClaudeCodeModelInput from '../../ClaudeCodeModelInput';
import type { ModelInfo } from '../../../lib/types';

export interface ModelSheetProps {
  /** Which harness the chat runs: Claude Code takes a typed model, pi picks from the catalog. */
  claudeCode: boolean;
  value: string | null;
  onChange: (spec: string | null) => void;
  models: ModelInfo[];
  /** What "Default" resolves to here, when the surface knows (ModelPicker#defaultSpec). */
  defaultSpec?: string | null;
  onClose: () => void;
}

/**
 * The chat's model, as a sheet: what the header kebab's "Model" row opens.
 *
 * One definition for the chat surfaces (calm fixes, 2026-10-27). ChatPanel had
 * one; the chat-window agent view had none, so its kebab row did nothing and
 * the model picker rode its PHONE composer instead, wrapping the toolbar onto a
 * third row (CHAT-20). The list is drawn IN the sheet (`ModelPicker inline`),
 * not as a popover floating over it (CHAT-13). Picking a model closes it.
 */
export default function ModelSheet({ claudeCode, value, onChange, models, defaultSpec, onClose }: ModelSheetProps) {
  const label = claudeCode ? 'Claude Code model' : 'Chat model';
  return (
    <BottomSheet label={label} onClose={onClose}>
      <div className="text-body font-semibold text-fg mb-3">{label}</div>
      {claudeCode ? (
        <ClaudeCodeModelInput value={value} onChange={onChange} />
      ) : (
        <ModelPicker
          value={value}
          onChange={(spec) => { onChange(spec); onClose(); }}
          models={models}
          placeholder="Default"
          defaultSpec={defaultSpec}
          inline
        />
      )}
      {value && (
        <button
          type="button"
          onClick={() => { onChange(null); onClose(); }}
          className="w-full mt-3 py-2 coarse:min-h-11 text-body text-fg-2 hover:text-fg transition-colors"
        >
          Reset to default
        </button>
      )}
    </BottomSheet>
  );
}
