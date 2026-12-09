# PRD: Accessible Landing Page (GAN Example)

This is a minimal GAN example. It intentionally starts with a flawed HTML file
so the critic can catch issues on the first pass.

## Overview

A single-page landing page that must be accessible (a11y compliant), visually coherent
(no AI-slop color choices), and have working internal navigation.

## Rubric

- Accessibility (weight: 3): All images have alt text, form inputs have labels, color contrast >= 4.5:1
- Design Quality (weight: 2): No purple-gradient-on-white, no generic emoji dumps
- Functionality (weight: 3): All internal links resolve, no broken anchors
- Code Quality (weight: 2): No console.log in production, no TODO/FIXME comments

Verification:
- npx playwright test tests/a11y.spec.ts --reporter=dot

## Stories

### US-001: Accessible hero section [Priority: 1]

The hero section must meet WCAG AA accessibility standards.

- [ ] All images in the hero have descriptive alt text (not empty, not "image")
- [ ] Hero heading is an H1 and there is only one H1 on the page
- [ ] Text-to-background color contrast ratio is at least 4.5:1
- [ ] No purple-gradient-over-white text (unreadable combination)
- [ ] Page passes `npx playwright test tests/a11y.spec.ts`

### US-002: Working navigation [Priority: 2]

All navigation links must resolve correctly.

- [ ] Every `<a href="#...">` anchor link resolves to an existing element ID on the page
- [ ] Navigation is keyboard-accessible (Tab + Enter)
- [ ] No `href="javascript:void(0)"` placeholder links remain
