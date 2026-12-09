/** Shared localStorage helpers with safe try-catch wrappers. */

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function loadNumber(key: string, fallback: number): number {
  try {
    const v = localStorage.getItem(key);
    if (v !== null) {
      const n = Number(v);
      if (!isNaN(n)) return n;
    }
  } catch { /* ignore */ }
  return fallback;
}

export function loadString<T extends string>(key: string, fallback: T, allowed: T[]): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    if (v !== null && allowed.includes(v)) return v;
  } catch { /* ignore */ }
  return fallback;
}

export function loadJson<T>(key: string, fallback: T, validate: (v: unknown) => v is T): T {
  try {
    const v = localStorage.getItem(key);
    if (v) {
      const parsed = JSON.parse(v);
      if (validate(parsed)) return parsed;
    }
  } catch { /* ignore */ }
  return fallback;
}

export function saveToStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}
