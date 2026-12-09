interface PageSkeletonProps {
  variant?: 'cards' | 'table' | 'detail' | 'list' | 'graph';
  count?: number;
}

export default function PageSkeleton({ variant = 'cards', count = 3 }: PageSkeletonProps) {
  if (variant === 'graph') {
    return (
      <div
        className="flex flex-col rounded-lg overflow-hidden border border-line"
        style={{ height: 'calc(100dvh - 200px)', minHeight: 500 }}
      >
        <div className="skeleton h-11 w-full rounded-none flex-shrink-0" />
        <div className="skeleton flex-1 w-full rounded-none" />
      </div>
    );
  }

  if (variant === 'table') {
    return (
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        <div className="border-b border-line p-3">
          <div className="skeleton h-4 w-48" />
        </div>
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="px-4 py-3 border-b border-line">
            <div className="skeleton h-4 w-full" />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'list') {
    return (
      <div className="rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-3 py-3">
            <div className="skeleton h-7 w-7 rounded-full shrink-0" />
            <div className="flex-1 space-y-1.5">
              <div className="skeleton h-3.5 w-1/3" />
              <div className="skeleton h-3 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'detail') {
    return (
      <div className="space-y-4">
        <div className="skeleton h-8 w-64" />
        <div className="skeleton h-4 w-full" />
        <div className="skeleton h-4 w-3/4" />
        <div className="skeleton h-32 w-full rounded-lg" />
      </div>
    );
  }

  // 'cards' variant (default)
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skeleton h-32 w-full rounded-lg" />
      ))}
    </div>
  );
}
