import type { ComponentProps, Ref, RefObject } from 'react';
import ChatInputBar, { type ChatInputBarProps } from './ChatInputBar';
import TriggerDropdown, { type TriggerDropdownHandle } from './TriggerDropdown';

type TriggerItems = ComponentProps<typeof TriggerDropdown>['items'];

/**
 * Presentational input region: the ChatInputBar (textarea + attachments) plus
 * the slash-command TriggerDropdown. They share `inputAreaRef` as the dropdown
 * anchor, so they live together. All state + handlers stay in ChatPanel.
 */
export interface ChatComposerProps extends ChatInputBarProps {
  inputAreaRef: RefObject<HTMLDivElement | null>;
  dropdownRef: Ref<TriggerDropdownHandle>;
  dropdownItems: TriggerItems;
  dropdownVisible: boolean;
  onDropdownSelect: (item: TriggerItems[number]) => void;
  onDropdownDismiss: () => void;
}

export default function ChatComposer({
  inputAreaRef,
  dropdownRef,
  dropdownItems,
  dropdownVisible,
  onDropdownSelect,
  onDropdownDismiss,
  ...inputBarProps
}: ChatComposerProps) {
  return (
    <>
      <div ref={inputAreaRef}>
        <ChatInputBar {...inputBarProps} />
      </div>
      <TriggerDropdown
        ref={dropdownRef}
        items={dropdownItems}
        onSelect={onDropdownSelect}
        onDismiss={onDropdownDismiss}
        visible={dropdownVisible}
        anchorRef={inputAreaRef}
      />
    </>
  );
}
