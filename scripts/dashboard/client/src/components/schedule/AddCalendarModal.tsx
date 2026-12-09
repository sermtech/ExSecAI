import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { fetchGoogleAccounts, fetchAccountCalendars } from '../../lib/api/calendars';
import type { CalendarLayer, GoogleCalendarInfo } from '../../lib/types/calendar';

const LAYER_COLORS = [
  '#ef4444', '#f97316', '#eab308', '#22c55e',
  '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899',
];

interface AddCalendarModalProps {
  existingLayerIds: string[];
  onClose: () => void;
  onAdd: (layers: CalendarLayer[]) => void;
}

export default function AddCalendarModal({ existingLayerIds, onClose, onAdd }: AddCalendarModalProps) {
  const [step, setStep] = useState<'account' | 'calendars'>('account');
  const [selectedAccount, setSelectedAccount] = useState('');
  const [selectedCals, setSelectedCals] = useState<Map<string, { name: string; color: string }>>(new Map());
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  // Escape closes. This is a two-step picker with no free-text field, so the
  // only thing an accidental dismissal costs is re-selecting an account.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const { data: accounts, isLoading: loadingAccounts } = useQuery({
    queryKey: ['google-accounts'],
    queryFn: fetchGoogleAccounts,
  });

  const { data: calendars, isLoading: loadingCalendars } = useQuery({
    queryKey: ['google-calendars', selectedAccount],
    queryFn: () => fetchAccountCalendars(selectedAccount),
    enabled: !!selectedAccount,
  });

  const handleSelectAccount = (account: string) => {
    setSelectedAccount(account);
    setStep('calendars');
  };

  const toggleCal = (cal: GoogleCalendarInfo) => {
    const layerId = `gcal-${selectedAccount.split('@')[0]}-${cal.id}`;
    if (existingLayerIds.includes(layerId)) return; // already added

    setSelectedCals(prev => {
      const next = new Map(prev);
      if (next.has(cal.id)) {
        next.delete(cal.id);
      } else {
        const colorIdx = (prev.size) % LAYER_COLORS.length;
        next.set(cal.id, { name: cal.summary, color: LAYER_COLORS[colorIdx] });
      }
      return next;
    });
  };

  const handleSubmit = () => {
    const layers: CalendarLayer[] = [];
    for (const [calId, info] of selectedCals) {
      layers.push({
        id: `gcal-${selectedAccount.split('@')[0]}-${calId}`,
        type: 'google',
        account: selectedAccount,
        calendarId: calId,
        calendarName: info.name,
        label: `${info.name} (${selectedAccount})`,
        color: info.color,
        visible: true,
      });
    }
    onAdd(layers);
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-scrim flex items-center justify-center z-modal" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-calendar-title"
        className="bg-surface rounded-xl shadow-lg p-4 sm:p-6 max-w-md w-full mx-4 border border-line max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="add-calendar-title" className="text-title font-semibold">
            {step === 'account' ? 'Select Google Account' : 'Select Calendars'}
          </h2>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>

        {step === 'account' && (
          <div className="space-y-2">
            {loadingAccounts && <div className="text-body text-fg-muted">Loading accounts...</div>}
            {accounts && accounts.length === 0 && (
              <div className="text-body text-fg-muted p-4 text-center">
                No Google accounts authorized.
                <br />
                <span className="text-cap">Run the google-all skill to authorize an account.</span>
              </div>
            )}
            {accounts?.map(account => (
              <button
                key={account}
                onClick={() => handleSelectAccount(account)}
                className="active:scale-[0.97] w-full text-left px-3 py-2.5 min-h-11 rounded-md border border-line hover:bg-surface-2 text-body truncate transition-colors"
                title={account}
              >
                {account}
              </button>
            ))}
          </div>
        )}

        {step === 'calendars' && (
          <>
            <div className="flex items-center gap-2 text-cap text-fg-2 mb-3 min-w-0">
              <span className="truncate" title={selectedAccount}>Account: {selectedAccount}</span>
              <Button variant="ghost" size="sm" onClick={() => setStep('account')} className="shrink-0">
                Change
              </Button>
            </div>
            <div className="space-y-1 max-h-64 overflow-y-auto">
              {loadingCalendars && <div className="text-body text-fg-muted">Loading calendars...</div>}
              {calendars?.map(cal => {
                const layerId = `gcal-${selectedAccount.split('@')[0]}-${cal.id}`;
                const alreadyAdded = existingLayerIds.includes(layerId);
                const selected = selectedCals.has(cal.id);
                return (
                  <label
                    key={cal.id}
                    className={`flex items-center gap-3 px-2 py-1.5 coarse:min-h-11 rounded-md cursor-pointer transition-colors ${
                      alreadyAdded ? 'opacity-40 cursor-not-allowed' : 'hover:bg-surface-2'
                    }`}
                  >
                    <TouchCheckbox
                      checked={selected || alreadyAdded}
                      disabled={alreadyAdded}
                      onChange={() => toggleCal(cal)}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-body truncate" title={cal.summary}>{cal.summary}</div>
                      {cal.primary && <span className="text-micro text-fg-muted">Primary</span>}
                      {alreadyAdded && <span className="text-micro text-fg-muted ml-1">Already added</span>}
                    </div>
                    {selected && (
                      <span
                        className="w-3 h-3 rounded-full flex-shrink-0"
                        style={{ backgroundColor: selectedCals.get(cal.id)?.color }}
                      />
                    )}
                  </label>
                );
              })}
            </div>
            <div className="flex items-center gap-2 pt-4 mt-4 border-t border-line">
              <Button onClick={onClose} className="flex-1">Cancel</Button>
              <Button
                variant="primary"
                onClick={handleSubmit}
                disabled={selectedCals.size === 0}
                className="flex-1 font-semibold"
              >
                Add {selectedCals.size > 0 ? `(${selectedCals.size})` : ''}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
