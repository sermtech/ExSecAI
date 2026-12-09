import { useState, useEffect, useRef } from 'react';
import { X, Save } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface PersonaEditorProps {
  personaPath: string;
  content: string;
  onSave: (content: string) => void;
  onClose: () => void;
}

export default function PersonaEditor({ personaPath, content, onSave, onClose }: PersonaEditorProps) {
  const [draft, setDraft] = useState(content);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  useEffect(() => {
    setDraft(content);
  }, [content]);

  /*
   * No Escape handler, deliberately. This surface has no scrim-click or any
   * other implicit dismissal either -- Save and the X are the only two ways
   * out, and the textarea holds a whole persona document the user may have
   * rewritten. Adding an Escape that discards it silently would be the single
   * most expensive keystroke in the app.
   */

  return (
    <div className="fixed inset-0 z-overlay flex items-center justify-center bg-scrim p-3">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="persona-editor-title"
        className="bg-bg border border-line rounded-xl w-[700px] max-w-full max-h-[80dvh] flex flex-col shadow-xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-line">
          <h3 id="persona-editor-title" className="text-sm font-semibold text-fg">
            Edit Persona: {personaPath.split('/').pop()}
          </h3>
          <div className="flex items-center gap-2">
            <Button variant="primary" icon={Save} onClick={() => onSave(draft)}>Save</Button>
            <IconButton icon={X} label="Close persona editor" onClick={onClose} />
          </div>
        </div>

        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          aria-label="Persona text"
          className="flex-1 p-4 text-sm coarse:text-lead font-mono bg-surface text-fg resize-none border-none outline-none min-h-[400px] max-lg:min-h-[50dvh]"
          spellCheck={false}
        />
      </div>
    </div>
  );
}
