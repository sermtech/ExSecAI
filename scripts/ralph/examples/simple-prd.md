# PRD: Add Health Check Endpoint
Branch: ralph/health-check

## Overview
Add a `/health` endpoint to the Express server that returns system status.
This is a simple 3-story PRD demonstrating the basic Ralph Loop format.

## Success Criteria
- Health endpoint returns JSON with status, uptime, and version
- All existing tests still pass
- New endpoint has its own test
- TypeScript compiles clean

## Out of Scope
- Authentication on health endpoint
- Detailed system metrics (CPU, memory)
- Dashboard integration

## Verification
Command: npm test && npx tsc --noEmit
Method: test + typecheck

## Stories

### US-001: Create health route handler [Priority: 1]
Create a new route file for the health endpoint that returns basic system info.

**Acceptance Criteria:**
- [ ] Create `scripts/dashboard/server/routes/health.js` with GET `/api/health` handler
- [ ] Returns JSON: `{ status: "ok", uptime: process.uptime(), version: "1.0.0", timestamp: new Date().toISOString() }`
- [ ] TypeScript/syntax check passes

**Notes:**

---

### US-002: Register health route in server [Priority: 2]
Wire up the health route in the Express server configuration.

**Acceptance Criteria:**
- [ ] Import and register health route in the server's route setup
- [ ] Endpoint accessible at `http://localhost:3001/api/health`
- [ ] Returns 200 status code with correct JSON structure
- [ ] Existing routes still work (no regressions)

**Notes:**

---

### US-003: Add health endpoint test [Priority: 3]
Write a basic test to verify the health endpoint works correctly.

**Acceptance Criteria:**
- [ ] Test file created for health endpoint
- [ ] Test verifies 200 status code
- [ ] Test verifies response contains `status`, `uptime`, `version`, `timestamp` fields
- [ ] All tests pass including new test

**Notes:**

---
