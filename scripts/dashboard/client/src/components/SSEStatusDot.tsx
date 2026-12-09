import { useEffect, useState } from 'react';

export function SSEStatusDot({
  connected,
  lastUpdate,
  staleAfterMs = 120_000,
}: {
  connected: boolean;
  lastUpdate: number;
  staleAfterMs?: number;
}) {
  // Sampled clock re-ticks every 30s so tooltip "updated Ns ago" text ages
  // naturally without calling Date.now() during render (impurity rule).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const stale = lastUpdate > 0 && now - lastUpdate >= staleAfterMs;
  const ageSec = lastUpdate > 0 ? Math.max(0, Math.round((now - lastUpdate) / 1000)) : null;

  let cls: string;
  let word: string;
  let title: string;
  if (!connected) {
    cls = 'bg-err';
    word = 'Reconnecting';
    title = 'Disconnected -- retrying';
  } else if (stale) {
    cls = 'bg-warn';
    word = 'Idle';
    title = ageSec !== null ? `Stream idle -- last update ${ageSec}s ago` : 'Stream idle';
  } else {
    cls = 'bg-ok';
    word = 'Live';
    title = ageSec !== null ? `Live -- updated ${ageSec}s ago` : 'Live';
  }

  // No pulse: a calm view allows one pulsing thing, and it belongs to work
  // that is actually running, not to the transport being connected.
  // The WORD carries the state (C3, TASKS-16): a colour-only dot with its
  // meaning in a tooltip told a phone nothing, since a finger cannot hover.
  return (
    <span className="inline-flex items-center gap-1.5 text-mini font-normal text-fg-muted" title={title}>
      <span aria-hidden="true" className={`inline-block w-1.5 h-1.5 rounded-full ${cls}`} />
      {word}
    </span>
  );
}
