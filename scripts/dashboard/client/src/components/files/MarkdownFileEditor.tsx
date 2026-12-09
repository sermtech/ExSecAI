import { useEffect, useRef, useCallback, type MutableRefObject } from 'react';
import { useFileContent } from '../../hooks/useFileContent';
import { textOf } from '../../lib/file-types';
import type { OpenFile, EditorActions } from '../../lib/types';
import MarkdownEditor from '../markdown/MarkdownEditor';

const MAX_HISTORY = 200;

interface MarkdownFileEditorProps {
  file: OpenFile;
  onContentChange: (content: string) => void;
  onSave?: (content: string) => void;
  actionsRef?: MutableRefObject<EditorActions | null>;
  /** When set, file content is read from this workspace instead of the project root. */
  workspaceId?: string;
}

export default function MarkdownFileEditor({ file, onContentChange, onSave, actionsRef, workspaceId }: MarkdownFileEditorProps) {
  const { data: fileContent, isLoading } = useFileContent(file.path, workspaceId);
  const initializedRef = useRef(false);

  // Undo/redo history
  const pastRef = useRef<string[]>([]);
  const futureRef = useRef<string[]>([]);
  const currentRef = useRef<string>(file.content ?? '');
  const isUndoRedoRef = useRef(false);

  const loadedText = textOf(fileContent);
  const content = file.content ?? loadedText ?? '';

  // Set initial content once loaded
  useEffect(() => {
    if (loadedText !== undefined && !initializedRef.current) {
      initializedRef.current = true;
      currentRef.current = loadedText;
      pastRef.current = [];
      futureRef.current = [];
      if (!file.isDirty) {
        onContentChange(loadedText);
      }
    }
  }, [loadedText, file.isDirty, onContentChange]);

  const handleChange = useCallback((value: string) => {
    if (!isUndoRedoRef.current) {
      pastRef.current.push(currentRef.current);
      if (pastRef.current.length > MAX_HISTORY) {
        pastRef.current.shift();
      }
      futureRef.current = [];
    }
    isUndoRedoRef.current = false;
    currentRef.current = value;
    onContentChange(value);
  }, [onContentChange]);

  // Expose actions
  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = {
      undo: () => {
        if (pastRef.current.length === 0) return;
        const prev = pastRef.current.pop()!;
        futureRef.current.push(currentRef.current);
        isUndoRedoRef.current = true;
        currentRef.current = prev;
        onContentChange(prev);
      },
      redo: () => {
        if (futureRef.current.length === 0) return;
        const next = futureRef.current.pop()!;
        pastRef.current.push(currentRef.current);
        isUndoRedoRef.current = true;
        currentRef.current = next;
        onContentChange(next);
      },
    };
  }, [actionsRef, onContentChange]);

  const handleSave = useCallback(() => {
    if (onSave) onSave(content);
  }, [onSave, content]);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center text-fg-muted text-body">
        Loading file...
      </div>
    );
  }

  return (
    <MarkdownEditor
      content={content}
      onChange={handleChange}
      onSave={handleSave}
      filePath={file.path}
      modeKey="file"
      className="h-full !rounded-none !border-0"
    />
  );
}
