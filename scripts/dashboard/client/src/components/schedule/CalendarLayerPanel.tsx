import { RefreshCw, Plus, X, Layers } from 'lucide-react';
import type { CalendarsConfig, CalendarLayer } from '../../lib/types/calendar';
import { Button, CONTROL_BASE } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';

interface CalendarLayerPanelProps {
  config: CalendarsConfig | undefined;
  isSyncing: boolean;
  onToggleLayer: (layerId: string, visible: boolean) => void;
  onSync: () => void;
  onToggleAutoSync: (enabled: boolean) => void;
  onAddCalendar: () => void;
  onRemoveLayer: (layerId: string) => void;
}

const layerName = (l: CalendarLayer) => l.label || l.calendarName || l.calendarId || l.id;

/**
 * Below lg the panel spans the column above the calendar (SchedulePage stacks
 * them); a fixed 224px rail beside a 7-column month left the grid ~90px wide on
 * a phone.
 */
export default function CalendarLayerPanel({
  config,
  isSyncing,
  onToggleLayer,
  onSync,
  onToggleAutoSync,
  onAddCalendar,
  onRemoveLayer,
}: CalendarLayerPanelProps) {
  const layers = config?.layers || [];
  const hasGoogleLayers = layers.some(l => l.type === 'google');
  const autoSync = !!config?.autoSyncEnabled;

  return (
    <div className="w-full lg:w-56 flex-shrink-0 rounded-xl border border-line bg-surface p-3 space-y-3 self-start">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-cap font-semibold text-fg-2">
          <Icon icon={Layers} size="xs" />
          Calendar Layers
        </div>
        {hasGoogleLayers && (
          <IconButton
            icon={RefreshCw}
            label="Sync Google Calendars"
            size="sm"
            onClick={onSync}
            disabled={isSyncing}
            className={isSyncing ? '[&_svg]:animate-spin' : undefined}
          />
        )}
      </div>

      <div className="space-y-1">
        {layers.map(layer => (
          <LayerRow
            key={layer.id}
            layer={layer}
            onToggle={(visible) => onToggleLayer(layer.id, visible)}
            onRemove={layer.type === 'google' ? () => onRemoveLayer(layer.id) : undefined}
          />
        ))}
      </div>

      <Button size="sm" icon={Plus} fullWidth onClick={onAddCalendar} className="border-dashed">
        Add Calendar
      </Button>

      {hasGoogleLayers && (
        <div className="flex items-center justify-between pt-2 border-t border-line">
          <span id="layer-autosync-label" className="text-cap text-fg-muted">Auto-sync</span>
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            aria-labelledby="layer-autosync-label"
            onClick={() => onToggleAutoSync(!autoSync)}
            className={`${CONTROL_BASE} h-6 coarse:min-h-11 min-w-11 px-2 text-cap ${
              autoSync ? 'bg-ok/15 text-ok border-ok/30' : 'bg-surface-2 text-fg-muted border-line'
            }`}
          >
            {autoSync ? 'ON' : 'OFF'}
          </button>
        </div>
      )}
    </div>
  );
}

function LayerRow({
  layer,
  onToggle,
  onRemove,
}: {
  layer: CalendarLayer;
  onToggle: (visible: boolean) => void;
  onRemove?: () => void;
}) {
  const name = layerName(layer);
  return (
    <div className="flex items-center gap-2 px-1 rounded hover:bg-surface-2 transition-colors group">
      <label className="flex items-center gap-2 flex-1 min-w-0 min-h-7 coarse:min-h-11 cursor-pointer">
        <input
          type="checkbox"
          checked={layer.visible}
          onChange={() => onToggle(!layer.visible)}
          className="sr-only"
        />
        <span
          aria-hidden="true"
          className={`w-3 h-3 rounded-sm border-2 flex-shrink-0 transition-colors ${
            layer.visible ? 'border-transparent' : 'border-line'
          }`}
          style={layer.visible ? { backgroundColor: layer.color } : undefined}
        />
        <span className="text-cap text-fg-2 truncate" title={name}>{name}</span>
      </label>
      {onRemove && (
        // Hover-revealed with a mouse only; always shown on a finger (Rule H4).
        <IconButton
          icon={X}
          label={`Remove ${name}`}
          size="sm"
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          className="fine:opacity-0 fine:group-hover:opacity-100 focus-visible:opacity-100"
        />
      )}
    </div>
  );
}
