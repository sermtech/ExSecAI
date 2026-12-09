// @vitest-environment jsdom
/**
 * The owner's reported bug (2026-10-01): the chat side pane and AgentLane open
 * EVERY file in Monaco, so a JPG failed JSON parsing and showed an error where
 * the picture should be. The modal now renders through the one FileViewer by
 * the SERVER's kind, and offers Save only for text.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { ApiError } from '../../../lib/api/base';
import AgentFileEditorModal from './AgentFileEditorModal';

const api = vi.hoisted(() => ({
  fetchWorkspaceFileContent: vi.fn(),
  saveWorkspaceFileContent: vi.fn(),
}));
vi.mock('../../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../../lib/api')>()),
  fetchWorkspaceFileContent: api.fetchWorkspaceFileContent,
  saveWorkspaceFileContent: api.saveWorkspaceFileContent,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../../files/SimpleMonacoEditor', () => ({
  default: (p: { content: string; onChange: (c: string) => void }) => (
    <textarea data-testid="monaco" value={p.content} onChange={(e) => p.onChange(e.target.value)} />
  ),
}));

const MOD = '2026-10-01T10:00:00.000Z';

beforeEach(() => {
  api.fetchWorkspaceFileContent.mockReset();
  api.saveWorkspaceFileContent.mockReset();
  toast.mockReset();
});
afterEach(cleanup);

describe('AgentFileEditorModal', () => {
  it('shows a JPG as an image from the raw URL, with no editor and no Save', async () => {
    api.fetchWorkspaceFileContent.mockResolvedValue({ path: 'p/photo.jpg', fileType: 'image', size: 10, modified: MOD });
    render(<AgentFileEditorModal workspaceId="ws1" filePath="p/photo.jpg" onClose={() => {}} />);
    const img = await screen.findByRole('img');
    expect(img.getAttribute('src')).toBe('/api/workspaces/ws1/files/content?path=p%2Fphoto.jpg&raw=1');
    expect(screen.queryByTestId('monaco')).toBeNull();
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });

  it('shows a docx as the file card with Download', async () => {
    api.fetchWorkspaceFileContent.mockResolvedValue({ path: 'r.docx', fileType: 'binary', size: 2048, modified: MOD });
    render(<AgentFileEditorModal workspaceId="ws1" filePath="r.docx" onClose={() => {}} />);
    expect(await screen.findByText('Binary file')).toBeTruthy();
    expect(screen.queryByTestId('monaco')).toBeNull();
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });

  it('edits text and saves against the mtime it was read at', async () => {
    api.fetchWorkspaceFileContent.mockResolvedValue({ path: 'a.ts', fileType: 'text', size: 3, modified: MOD, content: 'abc' });
    api.saveWorkspaceFileContent.mockResolvedValue({ ok: true, path: 'a.ts', modified: '2026-10-01T10:05:00.000Z' });
    const onSaved = vi.fn();
    render(<AgentFileEditorModal workspaceId="ws1" filePath="a.ts" onClose={() => {}} onSaved={onSaved} />);
    fireEvent.change(await screen.findByTestId('monaco'), { target: { value: 'abcd' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.saveWorkspaceFileContent).toHaveBeenCalledWith('ws1', 'a.ts', 'abcd', MOD);
  });

  it('a refused (409) save says the file moved and keeps the edit unsaved', async () => {
    api.fetchWorkspaceFileContent.mockResolvedValue({ path: 'a.ts', fileType: 'text', size: 3, modified: MOD, content: 'abc' });
    api.saveWorkspaceFileContent.mockRejectedValue(new ApiError(409, '{"error":"conflict"}'));
    render(<AgentFileEditorModal workspaceId="ws1" filePath="a.ts" onClose={() => {}} />);
    fireEvent.change(await screen.findByTestId('monaco'), { target: { value: 'abcd' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/changed/i)));
    expect(screen.getByText('unsaved')).toBeTruthy();
  });
});
