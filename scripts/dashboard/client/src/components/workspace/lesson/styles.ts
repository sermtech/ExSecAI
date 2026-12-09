import type { CSSProperties } from 'react';

// Shared inline style constants for the lesson content (kept in a .ts file so
// the content .tsx files export only components, per react-refresh).

export const serif = 'var(--lv-serif)';

export const proseP: CSSProperties = {
  fontFamily: serif, fontSize: 18, lineHeight: 1.72, color: 'var(--lv-body)',
  margin: 0, borderRadius: 8, padding: '4px 10px', marginLeft: -10, marginRight: -10,
};

export const h2Style: CSSProperties = {
  fontFamily: serif, fontSize: 26, fontWeight: 600, color: 'var(--text-primary)',
  margin: '14px 0 0', letterSpacing: '-.01em', borderRadius: 8, padding: '2px 8px', marginLeft: -8,
};

export const frame: CSSProperties = {
  margin: 0, borderRadius: 'var(--lv-radius)', overflow: 'hidden', border: '1px solid var(--border-default)',
};

export const box: CSSProperties = {
  border: '1px solid var(--border-default)', borderRadius: 'var(--lv-radius)',
  background: 'var(--bg-secondary)', padding: '18px 20px',
};

export const sectionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 18 };
