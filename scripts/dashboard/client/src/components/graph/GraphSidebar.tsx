import { useRef, useState } from 'react';
import { X, Loader2, GitBranch, Pencil, Trash2, Plus, Zap, Archive, Crosshair, Search, Copy, FileText, Route, RotateCcw } from 'lucide-react';
import {
  useGraphEntity,
  useGraphSearch,
  useUpdateGraphEntity, useDeleteGraphEntity, useSupersedeGraphEntity,
  useCreateGraphRelationship, useDeleteGraphRelationship,
  useEntityImpact,
} from '../../hooks/useGraph';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getEntityColor, PATH_COLOR } from './graph-colors';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';
import { Field, Input, Textarea } from '../ui/Field';
import { OverflowMenu, MENU_ROW } from '../ui/OverflowMenu';
import { describeError, isNotFound, splitProvenance } from './graph-view-state';
import type { GraphEntityEdge } from '../../lib/types/graph';

function computeEdgeKey(source: string, target: string): string {
  return source < target ? `${source}||${target}` : `${target}||${source}`;
}

interface GraphSidebarProps {
  selectedNodeId: string | null;
  onClose: () => void;
  onNodeClick: (id: string) => void;
  pathFrom: { id: string; name: string } | null;
  onSetPathFrom: (node: { id: string; name: string }) => void;
  onClearPath: () => void;
  pathReady?: boolean;
  onFocusNode?: (id: string) => void;
  onFindSimilar?: (query: string) => void;
  onDocFilter?: (docs: string[]) => void;
}

/** Section heading: sentence case, not a tracked micro-label. */
const SECTION = 'text-cap font-semibold text-fg';

interface EdgeRowProps {
  edge: GraphEntityEdge;
  selectedNodeId: string;
  onNodeClick: (id: string) => void;
}

function EdgeRow({ edge, selectedNodeId, onNodeClick }: EdgeRowProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteRel = useDeleteGraphRelationship();

  const otherName = edge.source === selectedNodeId ? edge.target_name : edge.source_name;
  const otherId = edge.source === selectedNodeId ? edge.target : edge.source;
  const edgeKey = computeEdgeKey(edge.source, edge.target);

  function handleConfirmDelete() {
    deleteRel.mutate(edgeKey, {
      onSuccess: () => setConfirmDelete(false),
    });
  }

  return (
    <div className="text-cap space-y-0.5">
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-mini text-fg-muted truncate flex-1" title={edge.keywords}>
          {edge.keywords}
        </span>
        <span className="text-fg-muted" aria-hidden="true">-&gt;</span>
        <button
          onClick={() => onNodeClick(otherId)}
          className="active:opacity-70 text-fg hover:underline truncate max-w-[96px] coarse:min-h-11"
        >
          {otherName}
        </button>
        {!confirmDelete && (
          <IconButton icon={X} label="Delete relationship" size="sm" onClick={() => setConfirmDelete(true)} className="-my-1.5 flex-shrink-0" />
        )}
      </div>
      {edge.description && !confirmDelete && (
        <p className="text-mini text-fg-muted leading-relaxed truncate">
          {edge.description}
        </p>
      )}
      {confirmDelete && (
        <div className="flex items-center gap-1.5 py-1">
          <span className="text-cap text-fg-2 flex-1">Delete this relationship?</span>
          <Button variant="danger" size="sm" loading={deleteRel.isPending} onClick={handleConfirmDelete}>Yes</Button>
          <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>No</Button>
        </div>
      )}
    </div>
  );
}

interface AddRelFormProps {
  selectedNodeId: string;
  onDone: () => void;
}

function AddRelForm({ selectedNodeId, onDone }: AddRelFormProps) {
  const [targetSearch, setTargetSearch] = useState('');
  const [targetId, setTargetId] = useState('');
  const [targetName, setTargetName] = useState('');
  const [showTargetDropdown, setShowTargetDropdown] = useState(false);
  const [keywords, setKeywords] = useState('');
  const [description, setDescription] = useState('');
  const createRel = useCreateGraphRelationship();
  const { data: targetResults } = useGraphSearch(targetSearch);

  function handleSubmit() {
    if (!targetId.trim()) return;
    createRel.mutate(
      { source_id: selectedNodeId, target_id: targetId.trim(), attrs: { keywords: keywords.trim() || undefined, description: description.trim() || undefined } },
      { onSuccess: onDone },
    );
  }

  return (
    <div className="space-y-2 border border-line rounded-lg p-2.5 bg-bg">
      <p className={SECTION}>Add relationship</p>
      {/* Target entity autocomplete */}
      <div className="relative">
        <Input
          type="text"
          aria-label="Target entity"
          placeholder="Search target entity..."
          value={targetName || targetSearch}
          onChange={e => { setTargetSearch(e.target.value); setTargetName(''); setTargetId(''); setShowTargetDropdown(true); }}
          onFocus={() => { if (targetResults?.entities.length) setShowTargetDropdown(true); }}
          onBlur={() => setTimeout(() => setShowTargetDropdown(false), 150)}
        />
        {showTargetDropdown && targetResults && targetResults.entities.length > 0 && (
          <div className="absolute top-full mt-1 left-0 right-0 z-dropdown bg-surface border border-line rounded-lg shadow-lg max-h-40 overflow-y-auto py-1">
            {targetResults.entities.slice(0, 6).map(e => (
              <button
                key={e.entity_id}
                onMouseDown={() => { setTargetId(e.entity_id); setTargetName(e.entity_name); setTargetSearch(''); setShowTargetDropdown(false); }}
                className={MENU_ROW}
              >
                <span className="text-fg truncate flex-1">{e.entity_name}</span>
                <span className="text-cap text-fg-muted flex-shrink-0">{e.entity_type}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <Input
        type="text"
        aria-label="Keywords"
        placeholder="Keywords (e.g. related_to, created_by)..."
        value={keywords}
        onChange={e => setKeywords(e.target.value)}
      />
      <Textarea
        aria-label="Description"
        placeholder="Description (optional)..."
        value={description}
        onChange={e => setDescription(e.target.value)}
        rows={2}
        className="resize-none"
      />
      <div className="flex gap-1.5">
        <Button variant="secondary" size="sm" fullWidth onClick={handleSubmit} disabled={!targetId} loading={createRel.isPending}>
          Add
        </Button>
        <Button variant="ghost" size="sm" fullWidth onClick={onDone}>Cancel</Button>
      </div>
      {createRel.isError && (
        <p className="text-cap text-err">{String(createRel.error)}</p>
      )}
    </div>
  );
}

export default function GraphSidebar({ selectedNodeId, onClose, onNodeClick, pathFrom, onSetPathFrom, onClearPath, pathReady, onFocusNode, onFindSimilar, onDocFilter }: GraphSidebarProps) {
  const entityQuery = useGraphEntity(selectedNodeId);
  const { data: entity, isLoading } = entityQuery;
  const [editMode, setEditMode] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [supersedeMode, setSupersedeMode] = useState(false);
  const [supersedeBy, setSupersedeBy] = useState('');
  const [showAddRel, setShowAddRel] = useState(false);
  const [showAllNeighbors, setShowAllNeighbors] = useState(false);
  const [showAllEdges, setShowAllEdges] = useState(false);
  const [impactEnabled, setImpactEnabled] = useState(false);
  const isMobile = useIsMobile();
  const mobilePanelRef = useRef<HTMLDivElement>(null);

  /*
   * ONLY on mobile. The same panel is a plain, non-modal column beside the
   * canvas on desktop -- no scrim, the graph stays usable -- and trapping focus
   * in a non-modal surface is worse than not trapping it at all. It is only the
   * phone layout that puts a blocking scrim over the page.
   *
   * No Escape here: the panel carries an inline edit form (name, type,
   * description) with no discard confirmation behind it. That is also why the
   * phone sheet is hand-built rather than `ui/BottomSheet`, which closes on
   * Escape and draws a grabber this panel would not honour.
   */
  useFocusTrap(mobilePanelRef, isMobile && !!selectedNodeId);

  const impactQuery = useEntityImpact(selectedNodeId, impactEnabled);
  const { data: impactData, isFetching: impactFetching } = impactQuery;

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState('');
  const [editDesc, setEditDesc] = useState('');

  const updateEntity = useUpdateGraphEntity();
  const deleteEntity = useDeleteGraphEntity();
  const supersedeEntity = useSupersedeGraphEntity();

  function handleSupersede() {
    if (!selectedNodeId) return;
    supersedeEntity.mutate(
      { id: selectedNodeId, byEntityId: supersedeBy.trim() || undefined },
      { onSuccess: () => { setSupersedeMode(false); setSupersedeBy(''); } },
    );
  }

  function openEdit() {
    if (!entity) return;
    setEditName(entity.entity_name);
    setEditType(entity.entity_type);
    setEditDesc(entity.description || '');
    setEditMode(true);
    setConfirmDelete(false);
    updateEntity.reset();
  }

  function handleSave() {
    if (!selectedNodeId) return;
    updateEntity.mutate(
      { id: selectedNodeId, updates: { entity_name: editName.trim(), entity_type: editType.trim().toLowerCase(), description: editDesc.trim() } },
      { onSuccess: () => setEditMode(false) },
    );
  }

  function handleDelete() {
    if (!selectedNodeId) return;
    deleteEntity.mutate(selectedNodeId, {
      onSuccess: () => onClose(),
    });
  }

  const impactTone = (score: number) => (score >= 0.7 ? 'text-err' : score >= 0.3 ? 'text-warn' : 'text-ok');
  const impactWord = (score: number) => (score >= 0.7 ? 'High impact' : score >= 0.3 ? 'Medium impact' : 'Low impact');

  const panelContent = (
    <>
      {/* Header: the entity itself, close on the right */}
      <div className="flex items-start gap-2 px-3 py-2.5 border-b border-line sticky top-0 bg-surface z-sticky">
        <div className="flex-1 min-w-0">
          {entity ? (
            <>
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: getEntityColor(entity.entity_type) }}
                  aria-hidden="true"
                />
                <h2 className="text-body font-semibold text-fg leading-tight truncate">{entity.entity_name}</h2>
              </div>
              <p className="text-cap text-fg-muted mt-0.5 ml-[18px]">
                <span className="capitalize">{entity.entity_type}</span>
                {' · '}
                <span className="font-mono tabular-nums">{entity.mention_count}</span> mentions
              </p>
            </>
          ) : (
            <h2 className="text-body font-semibold text-fg">Entity</h2>
          )}
        </div>
        {entity && !editMode && (
          <OverflowMenu
            label={entity.entity_name}
            size="sm"
            actions={[
              { label: 'Edit entity', icon: Pencil, onSelect: openEdit },
              {
                label: 'Supersede (mark as replaced)', icon: Archive,
                onSelect: () => { setSupersedeMode(true); setConfirmDelete(false); setEditMode(false); supersedeEntity.reset(); },
              },
              {
                label: 'Delete entity', icon: Trash2, danger: true,
                onSelect: () => { setConfirmDelete(true); setEditMode(false); setSupersedeMode(false); },
              },
            ]}
          />
        )}
        <IconButton icon={X} label="Close entity detail" size="sm" onClick={onClose} className="-my-0.5" />
      </div>

      <div className="flex-1 p-3 space-y-4 text-cap">
        {isLoading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-4 h-4 animate-spin text-fg-muted" />
          </div>
        )}

        {entity && !editMode && (
          <>
            {isMobile && (
              <p className="text-cap text-fg-muted -mt-1">Touch and hold a node for the same menu as right-click.</p>
            )}

            {/* Delete confirmation */}
            {confirmDelete && (
              <div role="alertdialog" aria-label="Delete entity" className="flex flex-col gap-2 p-2.5 border border-line rounded-lg bg-bg">
                <p className="text-cap text-fg">
                  Delete <span className="font-semibold">{entity.entity_name}</span>? This will remove all its relationships.
                </p>
                <div className="flex gap-1.5">
                  <Button variant="danger" size="sm" fullWidth loading={deleteEntity.isPending} onClick={handleDelete}>Delete</Button>
                  <Button variant="ghost" size="sm" fullWidth onClick={() => setConfirmDelete(false)}>Cancel</Button>
                </div>
                {deleteEntity.isError && (
                  <p className="text-cap text-err">{String(deleteEntity.error)}</p>
                )}
              </div>
            )}

            {/* Supersede form */}
            {supersedeMode && (
              <div className="flex flex-col gap-2 p-2.5 border border-line rounded-lg bg-bg">
                <p className="text-cap text-fg-2">
                  Mark <span className="font-semibold text-fg">{entity.entity_name}</span> as superseded. It will be hidden from search but stay dimmed in the graph.
                </p>
                <Field label="Replaced by (entity id, optional)">
                  <Input
                    type="text"
                    placeholder="e.g. new_entity_id"
                    value={supersedeBy}
                    onChange={e => setSupersedeBy(e.target.value)}
                    className="font-mono"
                  />
                </Field>
                <div className="flex gap-1.5">
                  <Button variant="secondary" size="sm" fullWidth loading={supersedeEntity.isPending} onClick={handleSupersede}>Supersede</Button>
                  <Button variant="ghost" size="sm" fullWidth onClick={() => { setSupersedeMode(false); setSupersedeBy(''); }}>Cancel</Button>
                </div>
                {supersedeEntity.isError && (
                  <p className="text-cap text-err">{String(supersedeEntity.error)}</p>
                )}
              </div>
            )}

            {/* Description: provenance arrives "<SEP>"-joined, one source per line,
                and long paths break instead of running under the panel edge. */}
            {entity.description && (() => {
              const lines = splitProvenance(entity.description);
              return lines.length > 1 ? (
                <ul className="space-y-1 text-cap text-fg-2 leading-relaxed break-all">
                  {lines.map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              ) : (
                <p className="text-cap text-fg-2 leading-relaxed break-words">{lines[0] ?? entity.description}</p>
              );
            })()}

            {/* The node menu's actions, reachable without right-click or long press */}
            <div className="flex gap-1.5 flex-wrap">
              <Button variant="secondary" size="sm" icon={Crosshair} onClick={() => onFocusNode?.(selectedNodeId!)}>
                Focus here
              </Button>
              <Button variant="secondary" size="sm" icon={Search} onClick={() => onFindSimilar?.(`${entity.entity_name} ${entity.description ?? ''}`)}>
                Find similar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={Copy}
                onClick={() => { navigator.clipboard?.writeText(entity.entity_name).catch(() => {}); }}
              >
                Copy name
              </Button>
              {entity.sources && entity.sources.length > 0 && onDocFilter && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={FileText}
                  onClick={() => onDocFilter(entity.sources!)}
                  title={`Filter graph to: ${entity.sources!.join(', ')}`}
                >
                  Filter to this document
                </Button>
              )}
            </div>

            {/* Neighbors */}
            {entity.neighbors.length > 0 && (
              <div className="space-y-1">
                <p className={SECTION}>
                  Neighbors <span className="font-mono tabular-nums text-fg-muted font-normal">{entity.neighbors.length}</span>
                </p>
                <div className="max-h-40 overflow-y-auto -mx-1">
                  {(showAllNeighbors ? entity.neighbors : entity.neighbors.slice(0, 20)).map(n => (
                    <button
                      key={n.entity_id}
                      onClick={() => onNodeClick(n.entity_id)}
                      className="active:opacity-70 w-full flex items-center gap-2 px-1 h-7 coarse:min-h-11 rounded-md hover:bg-surface-2 transition-colors text-left"
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                        style={{ backgroundColor: getEntityColor(n.entity_type) }}
                        aria-hidden="true"
                      />
                      <span className="text-cap text-fg truncate flex-1">
                        {n.entity_name}
                      </span>
                      <span className="text-mini text-fg-muted font-mono tabular-nums flex-shrink-0">
                        {n.degree}
                      </span>
                    </button>
                  ))}
                </div>
                {entity.neighbors.length > 20 && (
                  <Button variant="ghost" size="sm" fullWidth onClick={() => setShowAllNeighbors(v => !v)}>
                    {showAllNeighbors ? 'Show less' : `Show all ${entity.neighbors.length}`}
                  </Button>
                )}
              </div>
            )}

            {/* Top edges */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <p className={SECTION}>
                  Relationships <span className="font-mono tabular-nums text-fg-muted font-normal">{entity.edges.length}</span>
                </p>
                <IconButton icon={Plus} label="Add relationship" size="sm" onClick={() => setShowAddRel(v => !v)} className="-my-1.5" />
              </div>
              {entity.edges.length > 0 && (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {(showAllEdges ? entity.edges : entity.edges.slice(0, 10)).map((e) => (
                    <EdgeRow
                      key={`${e.source}||${e.target}`}
                      edge={e}
                      selectedNodeId={selectedNodeId!}
                      onNodeClick={onNodeClick}
                    />
                  ))}
                </div>
              )}
              {entity.edges.length > 10 && (
                <Button variant="ghost" size="sm" fullWidth onClick={() => setShowAllEdges(v => !v)}>
                  {showAllEdges ? 'Show less' : `Show all ${entity.edges.length}`}
                </Button>
              )}
              {showAddRel && (
                <AddRelForm
                  selectedNodeId={selectedNodeId!}
                  onDone={() => setShowAddRel(false)}
                />
              )}
            </div>

            {/* Impact analysis */}
            <div className="border-t border-line pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <p className={SECTION}>Impact</p>
                {!impactEnabled && (
                  <Button variant="ghost" size="sm" icon={Zap} onClick={() => setImpactEnabled(true)}>
                    Analyze
                  </Button>
                )}
              </div>
              {impactEnabled && (
                <div className="space-y-2">
                  {impactQuery.isError && !impactFetching && (
                    <div role="alert" className="flex items-start gap-2">
                      <p className="flex-1 min-w-0 text-cap text-err break-words">Could not analyse impact: {describeError(impactQuery.error)}</p>
                      <Button variant="secondary" size="sm" icon={RotateCcw} onClick={() => { void impactQuery.refetch(); }}>Retry</Button>
                    </div>
                  )}
                  {impactFetching && !impactData && (
                    <div className="flex items-center gap-1.5 text-cap text-fg-muted">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Analyzing...
                    </div>
                  )}
                  {impactData && (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="text-cap text-fg-muted">Score</span>
                        <span className={`font-mono tabular-nums text-cap font-semibold ${impactTone(impactData.impactScore)}`}>
                          {(impactData.impactScore * 100).toFixed(0)}%
                        </span>
                        <span className="text-cap text-fg-2">{impactWord(impactData.impactScore)}</span>
                      </div>
                      {impactData.directImpact.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-cap text-fg-muted">Direct <span className="font-mono tabular-nums">{impactData.directImpact.length}</span></p>
                          <div className="max-h-24 overflow-y-auto -mx-1">
                            {impactData.directImpact.slice(0, 8).map(n => (
                              <button
                                key={n.entity_id}
                                onClick={() => onNodeClick(n.entity_id)}
                                className="active:opacity-70 w-full flex items-center px-1 h-7 coarse:min-h-11 rounded-md hover:bg-surface-2 transition-colors text-left"
                              >
                                <span className="text-cap text-fg truncate flex-1">{n.entity_name}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {Object.entries(impactData.extendedImpact).map(([hop, nodes]) => (
                        nodes.length > 0 && (
                          <div key={hop}>
                            <p className="text-cap text-fg-muted capitalize">{hop.replace('hop', 'Hop ')} <span className="font-mono tabular-nums">{nodes.length}</span></p>
                          </div>
                        )
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Path buttons */}
            <div className="border-t border-line pt-3 space-y-2">
              <p className={SECTION}>Path</p>
              {!pathFrom && (
                <Button variant="secondary" size="sm" icon={Route} onClick={() => onSetPathFrom({ id: selectedNodeId!, name: entity.entity_name })}>
                  Set as path start
                </Button>
              )}
              {pathFrom && pathFrom.id === selectedNodeId && (
                <div className="flex items-center gap-1.5">
                  <span className="flex-1 inline-flex items-center gap-1.5 text-cap text-fg-2">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PATH_COLOR }} aria-hidden="true" />
                    Path start set
                  </span>
                  <Button variant="ghost" size="sm" onClick={onClearPath}>Clear</Button>
                </div>
              )}
              {pathFrom && pathFrom.id !== selectedNodeId && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-cap text-fg-muted flex-1 truncate">
                      From: <span className="text-fg">{pathFrom.name}</span>
                    </span>
                    <Button variant="ghost" size="sm" onClick={onClearPath}>Clear</Button>
                  </div>
                  <p className="inline-flex items-center gap-1.5 text-cap text-fg-2">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PATH_COLOR }} aria-hidden="true" />
                    {pathReady ? 'Path ready - see panel below' : `Finding path from ${pathFrom.name}...`}
                  </p>
                </div>
              )}
            </div>
          </>
        )}

        {/* Inline entity edit form */}
        {entity && editMode && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className={SECTION}>Edit entity</p>
              <IconButton icon={X} label="Cancel edit" size="sm" onClick={() => setEditMode(false)} className="-my-1.5" />
            </div>
            <div className="space-y-2">
              <Field label="Name">
                <Input type="text" value={editName} onChange={e => setEditName(e.target.value)} />
              </Field>
              <Field label="Type">
                <Input type="text" value={editType} onChange={e => setEditType(e.target.value)} />
              </Field>
              <Field label="Description">
                <Textarea value={editDesc} onChange={e => setEditDesc(e.target.value)} rows={3} className="resize-none" />
              </Field>
            </div>
            {updateEntity.isError && (
              <p className="text-cap text-err">{String(updateEntity.error)}</p>
            )}
            <div className="flex gap-1.5">
              <Button variant="primary" size="sm" fullWidth onClick={handleSave} disabled={!editName.trim()} loading={updateEntity.isPending}>
                Save
              </Button>
              <Button variant="ghost" size="sm" fullWidth onClick={() => setEditMode(false)}>Cancel</Button>
            </div>
          </div>
        )}

        {!entity && !isLoading && entityQuery.isError && !isNotFound(entityQuery.error) && (
          <div role="alert" className="flex flex-col items-center justify-center py-8 gap-2 text-center">
            <p className="text-cap text-err break-words">Could not load this entity: {describeError(entityQuery.error)}</p>
            <Button variant="secondary" size="sm" icon={RotateCcw} onClick={() => { void entityQuery.refetch(); }}>Retry</Button>
          </div>
        )}

        {!entity && !isLoading && entityQuery.isError && isNotFound(entityQuery.error) && (
          <div className="flex flex-col items-center justify-center py-8 gap-2">
            <GitBranch className="w-6 h-6 text-fg-muted" />
            <p className="text-cap text-fg-muted">Entity not found</p>
          </div>
        )}
      </div>
    </>
  );

  if (isMobile) {
    /* Phone: a sheet from the bottom, so the graph stays visible above it. */
    return (
      <>
        {selectedNodeId && (
          <div className="fixed inset-0 z-overlay bg-scrim" onClick={onClose} />
        )}
        <div
          ref={mobilePanelRef}
          role="dialog"
          aria-modal={selectedNodeId ? true : undefined}
          aria-label="Entity details"
          className={`fixed inset-x-0 bottom-0 z-modal max-h-[70dvh] flex flex-col rounded-t-xl border-t border-line bg-surface overflow-y-auto transition-transform duration-200 ${
            selectedNodeId ? 'translate-y-0 pointer-events-auto' : 'translate-y-full pointer-events-none'
          }`}
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          {panelContent}
        </div>
      </>
    );
  }

  // Desktop: width-transition container (no mount/unmount cycle)
  return (
    <div
      className={`flex-shrink-0 flex flex-col bg-surface overflow-hidden transition-all duration-200 ${
        selectedNodeId ? 'w-72 border-l border-line' : 'w-0'
      }`}
    >
      {/* Content fades in after width opens */}
      <div className={`flex flex-col min-h-0 overflow-y-auto transition-opacity duration-150 delay-50 ${selectedNodeId ? 'opacity-100' : 'opacity-0'}`}
           style={{ width: '18rem' }}>
        {panelContent}
      </div>
    </div>
  );
}
