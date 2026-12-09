// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import CourseSwitcher from './CourseSwitcher';
import { installMatchMedia } from '../../../test-utils/chat-surface-fixtures';
import type { LessonCourse } from '../../../lib/types/lesson';

// The switcher's menu is a DropdownMenu, which now springs open through
// lib/motion -- and motion reads `prefers-reduced-motion` live, which jsdom has
// no `matchMedia` to answer. Same shared stub the chat-surface tests use.
installMatchMedia();

afterEach(cleanup);

const mk = (id: string, title: string): LessonCourse => ({
  schemaVersion: 'lesson-course/v1', id, title, modules: [], createdAt: '', updatedAt: '',
});

describe('CourseSwitcher', () => {
  it('shows the active course in the trigger and lists every course on open', () => {
    render(<CourseSwitcher courses={[mk('lc-a', 'Alpha'), mk('lc-b', 'Beta')]} activeCourseId="lc-b" onSelect={() => {}} onNewCourse={() => {}} />);
    expect(screen.getByLabelText('Switch course').textContent).toContain('Beta');
    fireEvent.click(screen.getByLabelText('Switch course'));
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('New course')).toBeTruthy();
  });

  it('calls onSelect with the clicked course id', () => {
    const onSelect = vi.fn();
    render(<CourseSwitcher courses={[mk('lc-a', 'Alpha'), mk('lc-b', 'Beta')]} activeCourseId="lc-a" onSelect={onSelect} onNewCourse={() => {}} />);
    fireEvent.click(screen.getByLabelText('Switch course'));
    fireEvent.click(screen.getByText('Beta'));
    expect(onSelect).toHaveBeenCalledWith('lc-b');
  });

  it('calls onNewCourse from the menu', () => {
    const onNewCourse = vi.fn();
    render(<CourseSwitcher courses={[mk('lc-a', 'Alpha')]} activeCourseId="lc-a" onSelect={() => {}} onNewCourse={onNewCourse} />);
    fireEvent.click(screen.getByLabelText('Switch course'));
    fireEvent.click(screen.getByText('New course'));
    expect(onNewCourse).toHaveBeenCalled();
  });

  it('renders a static label and no switcher when there are no courses', () => {
    render(<CourseSwitcher courses={[]} activeCourseId={null} onSelect={() => {}} onNewCourse={() => {}} />);
    expect(screen.queryByLabelText('Switch course')).toBeNull();
    expect(screen.getByText('Lessons')).toBeTruthy();
  });

  it('still renders the switcher with a single course', () => {
    render(<CourseSwitcher courses={[mk('lc-a', 'Solo')]} activeCourseId="lc-a" onSelect={() => {}} onNewCourse={() => {}} />);
    expect(screen.getByLabelText('Switch course').textContent).toContain('Solo');
  });
});
