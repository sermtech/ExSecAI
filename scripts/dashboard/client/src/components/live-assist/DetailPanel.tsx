import { useState, useRef, useEffect } from 'react';
import { FileText, Pencil, Check, X, Loader2, Copy } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { updateLiveAssistCard } from '../../lib/api';
import type { ActionCard, TranscriptChunk } from '../../lib/types';
import UiBlocks from '../generative-ui/UiBlocks';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { HOVER_REVEAL } from '../ui/touch';
import { Input, Textarea } from '../ui/Field';

interface DetailPanelProps {
  card: ActionCard | null;
  chunks: TranscriptChunk[];
  sessionId?: string;
  runId?: string;
  editable?: boolean;
  streamingContent?: string;
}

type EditField = 'title' | 'summary' | 'fullContent' | null;

export default function DetailPanel({ card, chunks, sessionId, runId, editable, streamingContent }: DetailPanelProps) {
  const [editField, setEditField] = useState<EditField>(null);
  const [editValue, setEditValue] = useState('');
  const [copied, setCopied] = useState(false);
  const queryClient = useQueryClient();
  const streamingScrollRef = useRef<HTMLDivElement>(null);

  const canEdit = editable && sessionId && runId && card;

  // Auto-scroll streaming content to bottom
  useEffect(() => {
    if (streamingContent != null && streamingScrollRef.current) {
      streamingScrollRef.current.scrollTop = streamingScrollRef.current.scrollHeight;
    }
  }, [streamingContent]);

  const updateMut = useMutation({
    mutationFn: (updates: { title?: string; summary?: string; fullContent?: string }) =>
      updateLiveAssistCard(sessionId!, runId!, card!.cardId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-session', sessionId] });
      setEditField(null);
    },
  });

  const startEdit = (field: EditField) => {
    if (!field || !card) return;
    setEditField(field);
    setEditValue(card[field]);
  };

  const cancelEdit = () => {
    setEditField(null);
    setEditValue('');
  };

  const saveEdit = () => {
    if (!editField || !editValue.trim()) return;
    updateMut.mutate({ [editField]: editValue });
  };

  // Streaming view: card not yet finalized but content is arriving
  if (!card && streamingContent != null) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center gap-2 px-3 min-h-10 border-b border-line">
          <h2 className="text-body font-semibold text-fg">Card</h2>
          <span className="inline-flex items-center gap-1 text-cap text-fg-muted">
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            Writing
          </span>
        </div>
        <div ref={streamingScrollRef} className="flex-1 overflow-y-auto px-3 py-2">
          <div className="text-sm text-fg leading-relaxed whitespace-pre-wrap">
            {streamingContent || 'Analyzing transcript...'}
          </div>
          {/* A static caret: the status bar's dot is the one live signal. */}
          <span aria-hidden="true" className="inline-block w-1.5 h-4 ml-0.5 bg-fg-muted align-text-bottom" />
        </div>
      </div>
    );
  }

  // Empty state: no card selected, not streaming
  if (!card) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center px-3 min-h-10 border-b border-line">
          <h2 className="text-body font-semibold text-fg">Card</h2>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-fg-muted">
            <FileText className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <div className="text-sm">Select a card to view details</div>
          </div>
        </div>
      </div>
    );
  }

  // Find the source chunk
  const sourceChunk = chunks.find((c) => c.chunkId === card.chunkId);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center px-3 min-h-10 border-b border-line">
        <h2 className="text-body font-semibold text-fg">Card</h2>
        {card.edited && (
          <span className="ml-2 text-mini text-fg-muted italic">(edited)</span>
        )}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-4">
        {/* Title */}
        <div>
          {editField === 'title' ? (
            <EditableField
              value={editValue}
              onChange={setEditValue}
              onSave={saveEdit}
              onCancel={cancelEdit}
              isPending={updateMut.isPending}
              rows={1}
              inputType="input"
              label="Card title"
            />
          ) : (
            <div className="group flex items-start gap-1">
              <h3 className="text-title font-semibold text-fg flex-1">
                {card.title}
              </h3>
              {canEdit && (
                <IconButton icon={Pencil} label="Edit title" size="sm" className={HOVER_REVEAL} onClick={() => startEdit('title')} />
              )}
            </div>
          )}
          <div className="text-xs text-fg-muted font-mono tabular-nums mt-1">
            {new Date(card.timestamp).toLocaleString()}
          </div>
        </div>

        {/* Skills used (if any) */}
        {card.skillsUsed.length > 0 && (
          <div className="text-cap text-fg-muted">
            Skills used:{' '}
            <span className="font-mono">{card.skillsUsed.join(', ')}</span>
          </div>
        )}

        {/* Summary */}
        <div>
          <h4 className="text-cap font-semibold text-fg-2 mb-1">Summary</h4>
          {editField === 'summary' ? (
            <EditableField
              value={editValue}
              onChange={setEditValue}
              onSave={saveEdit}
              onCancel={cancelEdit}
              isPending={updateMut.isPending}
              rows={3}
              inputType="textarea"
              label="Card summary"
            />
          ) : (
            <div className="group flex items-start gap-1">
              <div className="text-sm text-fg-2 leading-relaxed flex-1">
                {card.summary}
              </div>
              {canEdit && (
                <IconButton icon={Pencil} label="Edit summary" size="sm" className={HOVER_REVEAL} onClick={() => startEdit('summary')} />
              )}
            </div>
          )}
        </div>

        {/* show_ui blocks: the visual answer, ahead of the prose */}
        <UiBlocks blocks={card.ui} />

        {/* Full content */}
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h4 className="text-cap font-semibold text-fg-2">Full content</h4>
            <IconButton
              icon={copied ? Check : Copy}
              label={copied ? 'Copied' : 'Copy to clipboard'}
              size="sm"
              onClick={() => {
                navigator.clipboard.writeText(card.fullContent).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            />
            {copied && <span role="status" className="text-mini text-ok font-medium">Copied!</span>}
          </div>
          {editField === 'fullContent' ? (
            <EditableField
              value={editValue}
              onChange={setEditValue}
              onSave={saveEdit}
              onCancel={cancelEdit}
              isPending={updateMut.isPending}
              rows={8}
              inputType="textarea"
              label="Card full content"
            />
          ) : (
            <div className="group flex items-start gap-1">
              <div className="text-sm text-fg leading-relaxed whitespace-pre-wrap flex-1">
                {card.fullContent}
              </div>
              {canEdit && (
                <IconButton icon={Pencil} label="Edit content" size="sm" className={HOVER_REVEAL} onClick={() => startEdit('fullContent')} />
              )}
            </div>
          )}
        </div>

        {/* Source transcript */}
        {sourceChunk && (
          <div className="border-t border-line pt-3">
            <h4 className="text-cap font-semibold text-fg-2 mb-2">Source transcript</h4>
            <div className="text-sm text-fg-2 italic rounded-md bg-surface-2 px-3 py-2">
              {sourceChunk.text}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Inline editable field used for title, summary, and fullContent. */
function EditableField({
  value,
  onChange,
  onSave,
  onCancel,
  isPending,
  rows,
  inputType,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
  isPending: boolean;
  rows: number;
  inputType: 'input' | 'textarea';
  label: string;
}) {
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && e.ctrlKey) {
      e.preventDefault();
      onSave();
    }
    if (e.key === 'Escape') onCancel();
  };

  return (
    <div className="space-y-1">
      {inputType === 'input' ? (
        <Input
          type="text"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
        />
      ) : (
        <Textarea
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          className="resize-none"
          rows={rows}
          autoFocus
        />
      )}
      <div className="flex items-center flex-wrap gap-2">
        <Button variant="primary" size="sm" icon={Check} loading={isPending} disabled={!value.trim()} onClick={onSave}>
          {isPending ? 'Saving...' : 'Save'}
        </Button>
        <Button size="sm" icon={X} onClick={onCancel}>
          Cancel
        </Button>
        <span className="hidden fine:inline text-mini text-fg-muted ml-auto">Ctrl+Enter to save</span>
      </div>
    </div>
  );
}
