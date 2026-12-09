// @vitest-environment jsdom
// TEMPORARY Phase 0 diagnostic -- delete with CaptureDiagnosticsPanel.tsx.
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import CaptureDiagnosticsPanel from './CaptureDiagnosticsPanel';
import {
  DIAG_STORAGE_KEY, emptyRecord, startRecording,
} from '../../lib/captureDiagnostics';

describe('CaptureDiagnosticsPanel', () => {
  beforeEach(() => { localStorage.clear(); });

  it('reports a previous page that ended mid-recording, and offers the three actions', () => {
    const t0 = Date.now() - 3_600_000;
    const prev = { ...startRecording(emptyRecord(t0), t0, 'cap-x'), heartbeatAt: t0 + 25 * 60_000 };
    localStorage.setItem(DIAG_STORAGE_KEY, JSON.stringify(prev));

    render(<CaptureDiagnosticsPanel />);

    expect(screen.getByRole('alert').textContent).toContain('25.0 min after recording started');
    for (const name of ['Copy report', 'Test storage', 'Clear log']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    expect(screen.getByText(/\(b\) pump ticks/)).toBeTruthy();
  });
});
