import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useWorkspaceAgent } from '../../hooks/useWorkspaceAgent';

function ConsumerWithNoProvider() {
  useWorkspaceAgent();
  return null;
}

describe('useWorkspaceAgent', () => {
  it('throws a clear error when rendered outside WorkspaceAgentProvider', () => {
    expect(() => renderToStaticMarkup(<ConsumerWithNoProvider />)).toThrow(
      'useWorkspaceAgent must be used within WorkspaceAgentProvider',
    );
  });
});
