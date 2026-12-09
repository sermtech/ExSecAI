// @vitest-environment jsdom
/** The app-level half of a chat card's "Open live assist": the window event navigates. */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useOpenLiveAssistRequests } from './useOpenLiveAssistRequests';
import { requestOpenLiveAssist } from '../lib/capability-client-actions';

afterEach(() => cleanup());

function Shell() {
  useOpenLiveAssistRequests();
  const loc = useLocation();
  return <span data-testid="location">{loc.pathname + loc.search}</span>;
}

describe('useOpenLiveAssistRequests', () => {
  it('navigates to /live-assist with the agent and the card id', () => {
    render(<MemoryRouter initialEntries={['/']}><Shell /></MemoryRouter>);
    act(() => { requestOpenLiveAssist('researcher', 'card-l'); });
    expect(screen.getByTestId('location').textContent).toBe('/live-assist?agent=researcher&card=card-l');
  });

  it('with no shell mounted the request throws instead of doing nothing', () => {
    expect(() => requestOpenLiveAssist('researcher', 'card-l')).toThrow('Nothing is listening');
  });
});
