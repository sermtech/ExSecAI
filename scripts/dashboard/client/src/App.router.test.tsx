// @vitest-environment jsdom
/**
 * The app's routes live under a DATA router, so a page may call `useBlocker`
 * (the Settings leave guard, SET-01). Under the old <BrowserRouter> that hook
 * threw "must be used within a data router" and /settings crashed.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider, useBlocker } from 'react-router-dom';

// The shell and the real Settings page pull in the whole app; the point here is
// the router the route tree sits in, so both are stood in for.
vi.mock('./components/Layout', () => ({ default: () => <Outlet /> }));
vi.mock('./pages/SettingsPage', () => ({
  default: function BlockerProbe() {
    const blocker = useBlocker(false);
    return <p>blocker {blocker.state}</p>;
  },
}));

import { AppRoutes } from './App';

describe('App routing', () => {
  it('a page calling useBlocker renders under the app route tree', async () => {
    const router = createMemoryRouter([{ path: '*', element: <AppRoutes /> }], { initialEntries: ['/settings'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('blocker unblocked')).toBeTruthy();
  });
});
