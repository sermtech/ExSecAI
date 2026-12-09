# PRD: Task Priority System
Branch: ralph/task-priority

## Overview
Add priority levels (Critical, High, Medium, Low) to the task system.
Tasks should be sortable by priority, and the dashboard should display
priority badges with color coding.

This is a medium-complexity PRD with 2 sprints and dependencies between stories.

## Success Criteria
- Tasks support 4 priority levels: critical, high, medium, low
- Dashboard displays colored priority badges
- Task list sorts by priority by default
- All tests pass with zero TypeScript errors

## Out of Scope
- Priority-based scheduling (tasks run in priority order)
- User-configurable priority colors
- Priority change notifications

## Verification
Command: npm test && npx tsc --noEmit
Method: test + typecheck

## Sprint 1: Data Layer

### US-001: Add priority parsing to task scanner [Priority: 1]
Extend the task file parser to recognize and extract the Priority field.

**Acceptance Criteria:**
- [ ] Task scanner parses `Priority:` field from task markdown files
- [ ] Supports values: `critical`, `high`, `medium`, `low` (case-insensitive)
- [ ] Defaults to `medium` when Priority field is missing
- [ ] TypeScript compiles clean

**Notes:**

---

### US-002: Add priority to task API response [Priority: 1]
Include the parsed priority in the task list API endpoint response.

**Acceptance Criteria:**
- [ ] GET `/api/tasks` response includes `priority` field for each task
- [ ] Priority values are lowercase strings: critical | high | medium | low
- [ ] Existing API consumers are not broken (backward compatible)

**Notes:**

---

### US-003: Sort tasks by priority [Priority: 2]
The task list should be sorted by priority (critical first, low last),
then by name within each priority level.

**Acceptance Criteria:**
- [ ] Task list API returns tasks sorted: critical > high > medium > low
- [ ] Within same priority, tasks are sorted alphabetically by name
- [ ] Sorting works correctly when some tasks have no Priority field

**Notes:**
Depends on: US-001, US-002

---

### US-REVIEW-S1: Sprint 1 Review Gate [Priority: 3]
Verify all Sprint 1 stories are complete and working.

**Acceptance Criteria:**
- [ ] All Sprint 1 stories (US-001, US-002, US-003) are marked complete
- [ ] All existing tests still pass
- [ ] TypeScript compiles with zero errors
- [ ] Manual verification: create a test task with `Priority: high` and confirm API returns it

**Notes:**

---

## Sprint 2: Dashboard UI

### US-004: Create PriorityBadge component [Priority: 1]
Build a reusable badge component that displays priority with color coding.

**Acceptance Criteria:**
- [ ] Component renders priority text with appropriate color
- [ ] Colors: critical=red, high=orange, medium=blue, low=gray
- [ ] Component accepts `priority` prop as string
- [ ] Component renders cleanly at different sizes

**Notes:**

---

### US-005: Add priority badges to task list [Priority: 2]
Integrate the PriorityBadge into the dashboard task list view.

**Acceptance Criteria:**
- [ ] Each task in the list shows its priority badge
- [ ] Badge appears next to task name/title
- [ ] Tasks without explicit priority show "medium" badge
- [ ] List visual layout is not broken

**Notes:**
Depends on: US-004

---

### US-006: Add priority filter to task list [Priority: 3]
Allow filtering the task list by priority level.

**Acceptance Criteria:**
- [ ] Filter dropdown/buttons for: All, Critical, High, Medium, Low
- [ ] Selecting a filter shows only tasks with that priority
- [ ] "All" is selected by default
- [ ] Filter state persists during the session (not lost on navigation)

**Notes:**
Depends on: US-005

---

### US-REVIEW-S2: Sprint 2 Review Gate [Priority: 4]
Final verification of the complete priority system.

**Acceptance Criteria:**
- [ ] All stories (US-001 through US-006) are marked complete
- [ ] All tests pass
- [ ] TypeScript compiles clean
- [ ] Dashboard shows priority badges correctly
- [ ] Filter works for all priority levels

**Notes:**

---
