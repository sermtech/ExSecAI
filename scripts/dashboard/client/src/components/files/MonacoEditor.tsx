import { useRef, useEffect, useCallback, type MutableRefObject } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { useFileContent } from '../../hooks/useFileContent';
import { textOf } from '../../lib/file-types';
import { useTheme } from '../../hooks/useTheme';
import type { OpenFile, EditorActions } from '../../lib/types';
import { getLanguageForFile } from './monaco-shared';
import { useEditorContentSync, type ContentSyncEditorRef } from './useEditorContentSync';

interface MonacoEditorProps {
  file: OpenFile;
  onContentChange: (content: string) => void;
  onSave: (content: string) => void;
  actionsRef?: MutableRefObject<EditorActions | null>;
  /** When set, file content is read from this workspace instead of the project root. */
  workspaceId?: string;
}

export default function MonacoEditor({ file, onContentChange, onSave, actionsRef, workspaceId }: MonacoEditorProps) {
  const { data: fileContent, isLoading } = useFileContent(file.path, workspaceId);
  const { isDark } = useTheme();
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const onSaveRef = useRef(onSave);
  useEffect(() => { onSaveRef.current = onSave; }, [onSave]);

  const language = getLanguageForFile(file.name);
  const content = file.content ?? textOf(fileContent) ?? '';

  // Same contract as SimpleMonacoEditor: the editor owns its buffer and only
  // genuinely external text is pushed in. This replaced both a controlled
  // `value` prop and a blind `setValue` on every refetch -- the latter fired
  // whenever `isDirty` was false, which the 2s auto-save clears BEFORE the
  // save response lands, so characters typed during the round trip could be
  // replaced by the older saved copy.
  const { rememberEmission, syncNow } = useEditorContentSync({
    // Cast explained at ContentSyncEditorRef.
    editorRef: editorRef as unknown as ContentSyncEditorRef,
    content,
    identity: file.path,
  });

  const handleMount: OnMount = useCallback((editor) => {
    editorRef.current = editor;
    // Add Ctrl+S save keybinding
    editor.addCommand(
      // Monaco KeyMod.CtrlCmd | Monaco KeyCode.KeyS
      2048 | 49, // CtrlCmd + S
      () => {
        const val = editor.getValue();
        onSaveRef.current(val);
      }
    );
    syncNow();
    // Expose undo/redo actions
    if (actionsRef) {
      actionsRef.current = {
        undo: () => editor.trigger('toolbar', 'undo', null),
        redo: () => editor.trigger('toolbar', 'redo', null),
      };
    }
  }, [actionsRef, syncNow]);

  const handleChange = useCallback((value: string | undefined) => {
    if (value === undefined) return;
    rememberEmission(value);
    onContentChange(value);
  }, [onContentChange, rememberEmission]);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center text-fg-muted text-body">
        Loading file...
      </div>
    );
  }

  return (
    <Editor
      height="100%"
      language={language}
      defaultValue={content}
      value={undefined}
      onChange={handleChange}
      onMount={handleMount}
      theme={isDark ? 'vs-dark' : 'vs'}
      loading={<div className="h-full flex items-center justify-center text-fg-muted text-body">Loading editor...</div>}
      options={{
        minimap: { enabled: false },
        fontSize: 13,
        fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
        lineNumbers: 'on',
        automaticLayout: true,
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        tabSize: 2,
        renderWhitespace: 'selection',
        bracketPairColorization: { enabled: true },
        padding: { top: 8 },
      }}
    />
  );
}
