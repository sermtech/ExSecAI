import { useState, useEffect, useCallback } from 'react';

const STORAGE_KEY = 'secretary-sidebar-collapsed';
const COLLAPSED_WIDTH = 48;
const EXPANDED_WIDTH = 264; // calm redesign: the prototype's sidebar width

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

// Set CSS variable synchronously before first render to avoid layout flash
const initialCollapsed = readCollapsed();
document.documentElement.style.setProperty(
  '--sidebar-width',
  (initialCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH) + 'px',
);

export function useSidebarState() {
  const [isCollapsed, setIsCollapsed] = useState(initialCollapsed);

  // Sync CSS custom property and persist to localStorage
  useEffect(() => {
    const width = isCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH;
    document.documentElement.style.setProperty('--sidebar-width', width + 'px');

    try {
      localStorage.setItem(STORAGE_KEY, String(isCollapsed));
    } catch {
      // ignore quota errors
    }
  }, [isCollapsed]);

  const toggleSidebar = useCallback(() => {
    setIsCollapsed(prev => !prev);
  }, []);

  return {
    isCollapsed,
    toggleSidebar,
    sidebarWidth: isCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH,
  };
}
