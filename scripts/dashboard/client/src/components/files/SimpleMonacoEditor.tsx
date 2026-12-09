import { useRef, useCallback, useEffect } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { useTheme } from '../../hooks/useTheme';
import { getLanguageForFile } from './monaco-shared';
import { useEditorContentSync, type ContentSyncEditorRef } from './useEditorContentSync';

interface SimpleMonacoEditorProps {
  content: string;
  filePath: string;
  onChange: (content: string) => void;
  onSave?: () => void;
  onMount?: (editor: Parameters<OnMount>[0]) => void;
  readOnly?: boolean;
}

/**
 * THE EDITOR OWNS ITS BUFFER. `value` is deliberately NOT handed to
 * @monaco-editor/react (it short-circuits on `undefined`), because its value
 * sync replaces the entire document with `forceMoveMarkers: true` whenever the
 * prop stops matching the buffer -- and that flag exists to drag every marker,
 * the caret included, to the end of the replaced range.
 *
 * That fired in normal use: on a 110 KB file the render round trip took
 * 100-300ms, lost the race with typing, and handed Monaco text from several
 * keystrokes ago. The caret jumped from line 400 to the last character of the
 * document and the characters typed in between were discarded.
 *
 * So `content` is treated as a seed plus an external-push channel: a value
 * this editor authored is ignored however late it arrives, and a genuinely
 * external one is applied as an edit that preserves the selection.
 */
export default function SimpleMonacoEditor({
  content,
  filePath,
  onChange,
  onSave,
  onMount: onMountProp,
  readOnly = false,
}: SimpleMonacoEditorProps) {
  const { isDark } = useTheme();
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const onSaveRef = useRef(onSave);
  useEffect(() => { onSaveRef.current = onSave; }, [onSave]);
  const onMountRef = useRef(onMountProp);
  useEffect(() => { onMountRef.current = onMountProp; }, [onMountProp]);

  const { rememberEmission, syncNow } = useEditorContentSync({
    // Cast explained at ContentSyncEditorRef.
    editorRef: editorRef as unknown as ContentSyncEditorRef,
    content,
    identity: filePath,
    readOnly,
  });

  const language = getLanguageForFile(filePath);

  const handleMount: OnMount = useCallback((editor) => {
    editorRef.current = editor;
    editor.addCommand(2048 | 49, () => onSaveRef.current?.()); // Ctrl+S
    syncNow();
    onMountRef.current?.(editor);
  }, [syncNow]);

  const handleChange = useCallback((value: string | undefined) => {
    if (value === undefined) return;
    rememberEmission(value);
    onChange(value);
  }, [onChange, rememberEmission]);

  return (
    <Editor
      height="100%"
      language={language}
      defaultValue={content}
      value={undefined}
      theme={isDark ? 'vs-dark' : 'light'}
      onChange={handleChange}
      onMount={handleMount}
      options={{
        minimap: { enabled: false },
        fontSize: 13,
        lineNumbers: 'on',
        wordWrap: 'on',
        scrollBeyondLastLine: false,
        automaticLayout: true,
        readOnly,
        padding: { top: 8 },
      }}
    />
  );
}
