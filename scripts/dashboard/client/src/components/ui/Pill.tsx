export function Pill({ active, onClick, size = 'md', children }: {
  active: boolean;
  onClick: () => void;
  size?: 'sm' | 'md';
  children: React.ReactNode;
}) {
  const sizeClass = size === 'sm'
    ? 'text-mini px-2 py-0.5'
    : 'text-cap px-2.5 py-1';
  return (
    <button
      onClick={onClick}
      className={`${sizeClass} font-medium rounded-md transition-press active:scale-95 whitespace-nowrap ${
 active
 ? 'bg-[var(--accent-primary)]/12 text-[var(--accent-primary)]'
 : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
 }`}
    >
      {children}
    </button>
  );
}
