import { useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { Users, Plus } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { useCouncils } from '../hooks/useCouncils';
import { CouncilList } from '../components/council/CouncilList';
import { CouncilDeliberation } from '../components/council/CouncilDeliberation';
import { CreateCouncil } from '../components/council/CreateCouncil';
import { EditCouncil } from '../components/council/EditCouncil';

function EmptyState({ onNew }: { onNew: () => void }) {
  return (
    <div className="max-md:hidden flex-1 flex flex-col items-center justify-center text-center px-6 dot-grid">
      <div className="w-11 h-11 rounded-xl bg-surface-2 border border-line flex items-center justify-center mb-3">
        <Users className="w-5 h-5 text-fg-2" />
      </div>
      <h3 className="text-body font-semibold text-fg mb-1">Ask a panel, not just one model</h3>
      <p className="text-body text-fg-2 max-w-[46ch] mb-5">
        A council is a few AI personas that argue your question live, then hand you the call with the dissent on record.
      </p>
      <Button variant="primary" icon={Plus} onClick={onNew}>New council</Button>
    </div>
  );
}

export default function CouncilsPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { data: councils } = useCouncils();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  // The workspace councils drawer opens this page at /councils?new=1&dir=...
  // The URL is READ as the source of truth rather than copied into state by an
  // effect: an effect that setStates on mount cascades a second render (and is
  // what react-hooks/set-state-in-effect exists to stop).
  const fromWorkspace = searchParams.get('new') === '1';
  const prefillDir = fromWorkspace ? (searchParams.get('dir') ?? '') : '';
  const showCreate = creating || fromWorkspace;

  // Leaving the create form must also drop the hand-off params, or the form
  // would immediately re-open from the URL it was opened by.
  const dropHandoff = () => { if (fromWorkspace) setSearchParams({}, { replace: true }); };
  const stopCreating = () => { setCreating(false); dropHandoff(); };
  const startCreating = () => { dropHandoff(); setCreating(true); setEditing(false); };
  const select = (cid: string) => { stopCreating(); setEditing(false); navigate(`/councils/${cid}`); };

  return (
    // Below lg the page takes its content's height and the app column scrolls it
    // (a fixed-height page clipped the stacked transcript + verdict on a phone);
    // below md it is master-detail: the list, or the open council, never both.
    <div className="flex min-h-0 lg:h-full">
      <CouncilList
        councils={councils || []}
        selectedId={id}
        phoneHidden={showCreate || !!id}
        asTitle={!showCreate && !id}
        onSelect={select}
        onNew={() => { startCreating(); navigate('/councils'); }}
      />
      {showCreate ? (
        // Keyed on the prefill so arriving from a workspace drawer while the
        // form is already open re-seeds it instead of keeping the old value.
        <CreateCouncil
          key={prefillDir}
          initialWorkspaceDir={prefillDir}
          onCreated={(cid) => { stopCreating(); navigate(`/councils/${cid}`); }}
          onCancel={stopCreating}
        />
      ) : editing && id ? (
        <EditCouncil key={id} councilId={id} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      ) : id ? (
        <CouncilDeliberation key={id} councilId={id} onBack={() => navigate('/councils')} onEdit={() => setEditing(true)} />
      ) : (
        <EmptyState onNew={startCreating} />
      )}
    </div>
  );
}
