// @vitest-environment jsdom
/**
 * The workflow detail header's delete control used to fire on a single click
 * with no confirmation and no accessible name (verified in a real browser:
 * one click produced "Workflow deleted" and the folder was gone from disk).
 * This pins the fix: the control is reachable by role/name, and deleting
 * requires an explicit confirm step naming the workflow.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { ConfirmProvider } from '../../contexts/ConfirmContext';
import WorkflowDeleteButton from './WorkflowDeleteButton';

const mutate = vi.fn();
const onDeleted = vi.fn();
let isPending = false;

vi.mock('../../hooks/useWorkflows', () => ({
  useDeleteWorkflow: () => ({ mutate, isPending }),
}));

beforeEach(() => { mutate.mockReset(); onDeleted.mockReset(); isPending = false; });
afterEach(cleanup);

function renderButton() {
  render(
    <ConfirmProvider>
      <WorkflowDeleteButton workflowId="wf-123" workflowName="Nightly Sync" onDeleted={onDeleted} />
    </ConfirmProvider>,
  );
}

describe('WorkflowDeleteButton', () => {
  it('has an accessible name identifying the workflow', () => {
    renderButton();
    expect(screen.getByRole('button', { name: /delete workflow "nightly sync"/i })).toBeTruthy();
  });

  it('does not delete on a single click -- it opens a confirmation instead', () => {
    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /delete workflow "nightly sync"/i }));
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText(/nightly sync/i)).toBeTruthy();
  });

  it('deletes once the confirmation is accepted', async () => {
    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /delete workflow "nightly sync"/i }));
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith('wf-123'));
    expect(onDeleted).toHaveBeenCalled();
  });

  it('leaves the workflow alone when the confirmation is cancelled', () => {
    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /delete workflow "nightly sync"/i }));
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(mutate).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
