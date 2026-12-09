import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import TextInputModal from './TextInputModal';
import ConfirmDialog from './ConfirmDialog';
import AddBlockMenu from './AddBlockMenu';

describe('lesson dialogs', () => {
  it('TextInputModal shows title, seeded input value, and testid', () => {
    const markup = renderToStaticMarkup(
      <TextInputModal title="New course" initialValue="X" onSubmit={() => {}} onClose={() => {}} />,
    );
    expect(markup).toContain('New course');
    expect(markup).toContain('value="X"');
    expect(markup).toContain('data-testid="text-input-modal"');
  });

  it('ConfirmDialog shows title, a confirm button, and testid', () => {
    const markup = renderToStaticMarkup(
      <ConfirmDialog title="Delete course?" onConfirm={() => {}} onClose={() => {}} />,
    );
    expect(markup).toContain('Delete course?');
    expect(markup).toContain('Delete');
    expect(markup).toContain('data-testid="confirm-dialog"');
  });

  it('AddBlockMenu lists all kinds and testid', () => {
    const markup = renderToStaticMarkup(
      <AddBlockMenu onPick={() => {}} onClose={() => {}} />,
    );
    expect(markup).toContain('Key terms');
    expect(markup).toContain('Flashcard');
    expect(markup).toContain('data-testid="add-block-menu"');
  });
});
