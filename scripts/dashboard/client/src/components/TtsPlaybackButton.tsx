import { useState, useCallback } from 'react';
import { Volume2, Loader2, Square } from 'lucide-react';
import { TOUCH_HIT } from './chat/touch';

interface TtsPlaybackButtonProps {
  text: string;
  isPlaying: boolean;
  onSpeak: (text: string, messageId: string) => void;
  onStop: () => void;
  messageId: string;
  disabled?: boolean;
}

/**
 * Inline speaker button for message bubbles.
 * States: idle, loading, playing.
 */
export default function TtsPlaybackButton({
  text,
  isPlaying,
  onSpeak,
  onStop,
  messageId,
  disabled,
}: TtsPlaybackButtonProps) {
  const [isLoading, setIsLoading] = useState(false);

  const handleClick = useCallback(() => {
    if (isPlaying) {
      onStop();
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    onSpeak(text, messageId);
    // Loading state will be cleared when audio starts playing or on error
    // For simplicity, clear after a short delay (audio starts quickly with streaming)
    setTimeout(() => setIsLoading(false), 500);
  }, [isPlaying, onSpeak, onStop, text, messageId]);

  if (disabled) return null;

  return (
    <button
      onClick={handleClick}
      // 24px with a mouse, 44px with a square hit layer on a finger.
      className={`${TOUCH_HIT} inline-flex items-center justify-center w-6 h-6 rounded transition-colors active:opacity-70 ${
        isPlaying
          ? 'text-accent hover:text-fg'
          : 'text-[var(--text-tertiary)] hover:text-fg-2'
      }`}
      title={isPlaying ? 'Stop playback' : 'Read aloud'}
      aria-label={isPlaying ? 'Stop playback' : 'Read aloud'}
    >
      {isLoading && !isPlaying ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : isPlaying ? (
        <Square className="w-3 h-3" />
      ) : (
        <Volume2 className="w-3.5 h-3.5" />
      )}
    </button>
  );
}
