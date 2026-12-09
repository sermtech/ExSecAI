import SavedPromptSuggestions from './SavedPromptSuggestions';
import VerseOfTheMoment from './VerseOfTheMoment';

/**
 * What a new, empty chat offers, in ChatMessageList's `emptySuggestions` slot:
 * three saved prompts, then a Bible verse when turned on. One component, so the
 * General chat (ChatPanel) and project chats (AgentChatView) cannot drift apart.
 */
export default function EmptyChatSuggestions({ onPick }: { onPick: (text: string) => void }) {
  return (
    <>
      <SavedPromptSuggestions onPick={onPick} />
      <VerseOfTheMoment />
    </>
  );
}
