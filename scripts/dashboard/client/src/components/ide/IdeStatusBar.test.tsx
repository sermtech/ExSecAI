// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import IdeStatusBar from './IdeStatusBar';

afterEach(cleanup);

describe('IdeStatusBar', () => {
  it('renders the workspace name, directory, and terminal count', () => {
    render(
      <IdeStatusBar
        workspaceName="ExSecAI"
        directory="E:/PROJECTS/exsecai"
        terminalCount={3}
        activeFilePath={null}
        isDirty={false}
      />,
    );
    expect(screen.getByText('ExSecAI')).toBeTruthy();
    expect(screen.getByText('E:/PROJECTS/exsecai')).toBeTruthy();
    expect(screen.getByText(/3 terminals/)).toBeTruthy();
  });

  it('shows the active file path with Modified when dirty', () => {
    render(
      <IdeStatusBar
        workspaceName="App"
        directory="C:/proj"
        terminalCount={1}
        activeFilePath="src/App.tsx"
        isDirty
      />,
    );
    expect(screen.getByText('src/App.tsx')).toBeTruthy();
    expect(screen.getByText('Modified')).toBeTruthy();
    expect(screen.getByText(/1 terminal$/)).toBeTruthy();
  });

  it('shows Saved when the active file is clean, and no file state when none is open', () => {
    const { rerender } = render(
      <IdeStatusBar workspaceName="App" directory="C:/proj" terminalCount={0} activeFilePath="a.md" isDirty={false} />,
    );
    expect(screen.getByText('Saved')).toBeTruthy();
    rerender(
      <IdeStatusBar workspaceName="App" directory="C:/proj" terminalCount={0} activeFilePath={null} isDirty={false} />,
    );
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.queryByText('Modified')).toBeNull();
  });

  it('reserves the chat button corner only when asked (phone layout, design Rule A2)', () => {
    const { container, rerender } = render(
      <IdeStatusBar workspaceName="App" directory="C:/proj" terminalCount={0} activeFilePath={null} isDirty={false} />,
    );
    const bar = () => container.firstElementChild as HTMLElement;
    expect(bar().className).not.toContain('pr-[4.5rem]');
    rerender(
      <IdeStatusBar workspaceName="App" directory="C:/proj" terminalCount={0} activeFilePath={null} isDirty={false} clearChatButton />,
    );
    expect(bar().className).toContain('pr-[4.5rem]');
  });
});
