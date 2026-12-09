import { useState, useEffect } from 'react';

// Self-contained ticking elapsed-time label (so only this node re-renders each
// second, not the whole card grid). Shows how long a running job has been going.
export default function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!since) return null;
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const label = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return <span className="tabular-nums">{label}</span>;
}
