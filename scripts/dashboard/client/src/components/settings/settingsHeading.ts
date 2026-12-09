import { createContext } from 'react';

/**
 * How a Settings section draws its title. On the phone a section is pushed as
 * its own page, so its title IS the page title (`h1`, the large title); on the
 * desktop several sections share the pane and each title is an `h2`.
 */
export const SectionTitleLevel = createContext<'page' | 'section'>('section');
