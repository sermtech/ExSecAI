// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  terminalRailStatus,
  editorRailStatus,
  explorerRailStatus,
  loadPanelPos,
  savePanelPos,
  loadPaneSize,
  savePaneSize,
  isTerminalFocusTarget,
  COLLAPSED_RAIL_PX,
  COLLAPSED_STRIP_PX,
} from './ide-layout';

const term = (id: string | null) => ({ alive: id !== null });
const file = (isDirty: boolean) => ({ isDirty });

describe('terminalRailStatus', () => {
  it('reports nothing when there are no terminals', () => {
    const s = terminalRailStatus([]);
    expect(s.count).toBe(0);
    expect(s.tone).toBe('none');
    expect(s.label).toBe('No terminals');
  });

  it('is green only when every terminal has a running shell', () => {
    const s = terminalRailStatus([term('a'), term('b'), term('c')]);
    expect(s.count).toBe(3);
    expect(s.tone).toBe('running');
    expect(s.label).toBe('3 terminals, all shells running');
  });

  it('is grey while any terminal is stopped, and says how many are', () => {
    const s = terminalRailStatus([term('a'), term('b'), term(null)]);
    expect(s.count).toBe(3);
    expect(s.tone).toBe('idle');
    expect(s.label).toBe('3 terminals, 1 stopped');
  });

  it('says terminal in the singular', () => {
    expect(terminalRailStatus([term('a')]).label).toBe('1 terminal, shell running');
    expect(terminalRailStatus([term(null)]).label).toBe('1 terminal, stopped');
  });
});

describe('editorRailStatus', () => {
  it('reports nothing when no editor is open', () => {
    const s = editorRailStatus([]);
    expect(s.count).toBe(0);
    expect(s.tone).toBe('none');
    expect(s.label).toBe('No open editors');
  });

  it('is amber when any open editor is unsaved', () => {
    const s = editorRailStatus([file(false), file(true)]);
    expect(s.count).toBe(2);
    expect(s.tone).toBe('attention');
    expect(s.label).toBe('2 open editors, 1 unsaved');
  });

  it('carries no dot when every editor is saved', () => {
    const s = editorRailStatus([file(false), file(false)]);
    expect(s.tone).toBe('none');
    expect(s.label).toBe('2 open editors, all saved');
  });

  it('says editor in the singular', () => {
    expect(editorRailStatus([file(true)]).label).toBe('1 open editor, unsaved');
    expect(editorRailStatus([file(false)]).label).toBe('1 open editor, saved');
  });

  it('treats a missing isDirty as saved', () => {
    expect(editorRailStatus([{}, {}]).tone).toBe('none');
  });
});

describe('explorerRailStatus', () => {
  it('claims no live state, because the explorer has none', () => {
    const s = explorerRailStatus();
    expect(s.count).toBe(0);
    expect(s.tone).toBe('none');
    expect(s.label).toBe('Explorer');
  });
});

describe('panel position storage', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to bottom with nothing stored', () => {
    expect(loadPanelPos()).toBe('bottom');
  });

  it('round-trips a stored position', () => {
    savePanelPos('right');
    expect(loadPanelPos()).toBe('right');
    savePanelPos('bottom');
    expect(loadPanelPos()).toBe('bottom');
  });

  it('falls back to bottom on a junk value', () => {
    localStorage.setItem('ide.panelPos', 'sideways');
    expect(loadPanelPos()).toBe('bottom');
  });
});

describe('remembered pane sizes', () => {
  beforeEach(() => localStorage.clear());

  it('returns the given fallback when nothing is remembered', () => {
    expect(loadPaneSize('ide-sidebar', 240)).toBe(240);
  });

  it('round-trips a size per pane', () => {
    savePaneSize('ide-sidebar', 310);
    savePaneSize('ide-tree', 180);
    expect(loadPaneSize('ide-sidebar', 240)).toBe(310);
    expect(loadPaneSize('ide-tree', 240)).toBe(180);
  });

  it('ignores a stored size that is not a usable number', () => {
    localStorage.setItem('ide.paneSizes', JSON.stringify({ 'ide-sidebar': 'wide', 'ide-tree': 0 }));
    expect(loadPaneSize('ide-sidebar', 240)).toBe(240);
    expect(loadPaneSize('ide-tree', 240)).toBe(240);
  });

  it('survives corrupt storage', () => {
    localStorage.setItem('ide.paneSizes', '{not json');
    expect(loadPaneSize('ide-sidebar', 240)).toBe(240);
    savePaneSize('ide-sidebar', 260);
    expect(loadPaneSize('ide-sidebar', 240)).toBe(260);
  });

  it('never remembers a size at or below the collapsed rail', () => {
    savePaneSize('ide-sidebar', COLLAPSED_RAIL_PX);
    expect(loadPaneSize('ide-sidebar', 240)).toBe(240);
  });
});

describe('isTerminalFocusTarget', () => {
  it('is true for a node inside a terminal view', () => {
    document.body.innerHTML = '<div class="xterm-container"><textarea id="t"></textarea></div>';
    expect(isTerminalFocusTarget(document.getElementById('t'))).toBe(true);
  });

  it('is true for the xterm element itself', () => {
    document.body.innerHTML = '<div class="xterm"><span id="row"></span></div>';
    expect(isTerminalFocusTarget(document.getElementById('row'))).toBe(true);
  });

  it('is false elsewhere on the page and for nothing', () => {
    document.body.innerHTML = '<div class="ide-root"><button id="b"></button></div>';
    expect(isTerminalFocusTarget(document.getElementById('b'))).toBe(false);
    expect(isTerminalFocusTarget(null)).toBe(false);
  });

  it('is false for a target that is not an element -- a keydown with nothing focused reports window', () => {
    expect(isTerminalFocusTarget(window)).toBe(false);
    expect(isTerminalFocusTarget(document)).toBe(false);
  });
});

describe('collapsed sizes', () => {
  it('leaves room for a 48px activity bar and a 28px strip', () => {
    expect(COLLAPSED_RAIL_PX).toBe(48);
    expect(COLLAPSED_STRIP_PX).toBe(28);
  });
});
