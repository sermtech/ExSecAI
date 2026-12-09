# PRD: REST API with Authentication
Branch: ralph/rest-api-auth

## Overview
Build a complete REST API for a task management service with JWT authentication.
This is a complex PRD demonstrating 3 sprints, review gates, and TDD methodology.

This PRD follows the RED-GREEN-VERIFY TDD pattern:
- RED: Write failing tests first
- GREEN: Implement code to pass tests
- VERIFY: Confirm tests catch regressions

## Success Criteria
- CRUD API for tasks (create, read, update, delete)
- JWT-based authentication (register, login, token refresh)
- Protected routes require valid JWT
- 90%+ test coverage on API routes
- Zero TypeScript errors

## Out of Scope
- Frontend/UI
- OAuth/social login
- Rate limiting
- File uploads

## Verification
Command: npm test -- --coverage && npx tsc --noEmit
Method: test + coverage + typecheck

## Sprint 1: Foundation (~4 stories)

### US-001: Set up test infrastructure [Priority: 1]
Configure the test runner and create test helpers for API testing.

**Acceptance Criteria:**
- [ ] Test runner configured (Vitest or Jest) with TypeScript support
- [ ] Test helper created for making HTTP requests to the API
- [ ] Test helper supports setting auth headers
- [ ] A placeholder test passes: `expect(true).toBe(true)`
- [ ] `npm test` runs and passes

**Notes:**

---

### US-002: Create user model and registration endpoint [Priority: 1]
Set up the user data model and POST /api/auth/register endpoint.

**Acceptance Criteria:**
- [ ] RED: Write tests for POST /api/auth/register (valid input, duplicate email, missing fields)
- [ ] GREEN: Implement user model with email (unique), hashed password, createdAt
- [ ] GREEN: POST /api/auth/register creates user and returns { success: true, user: { id, email } }
- [ ] GREEN: Returns 400 for duplicate email or missing fields
- [ ] VERIFY: Temporarily break password hashing, confirm test catches it, restore
- [ ] All tests pass

**Notes:**

---

### US-003: Implement login endpoint with JWT [Priority: 2]
Create POST /api/auth/login that returns a JWT token.

**Acceptance Criteria:**
- [ ] RED: Write tests for login (valid credentials, wrong password, unknown email)
- [ ] GREEN: POST /api/auth/login accepts { email, password }
- [ ] GREEN: Returns { success: true, token: "<jwt>" } on valid credentials
- [ ] GREEN: Returns 401 on invalid credentials
- [ ] GREEN: JWT contains user ID and email, expires in 24 hours
- [ ] VERIFY: Confirm test fails when JWT secret is wrong, restore
- [ ] All tests pass

**Notes:**
Depends on: US-002

---

### US-REVIEW-S1: Sprint 1 Review Gate [Priority: 3]
Verify authentication foundation is solid.

**Acceptance Criteria:**
- [ ] All Sprint 1 stories complete
- [ ] Registration creates users with hashed passwords
- [ ] Login returns valid JWT tokens
- [ ] All tests pass
- [ ] TypeScript compiles clean
- [ ] Test coverage >= 80% on auth routes

**Notes:**

---

## Sprint 2: Task CRUD (~5 stories)

### US-004: Create auth middleware [Priority: 1]
JWT verification middleware that protects routes.

**Acceptance Criteria:**
- [ ] RED: Write tests for middleware (valid token, expired token, missing token, malformed token)
- [ ] GREEN: Middleware extracts JWT from Authorization header (Bearer scheme)
- [ ] GREEN: Validates token and attaches user info to request
- [ ] GREEN: Returns 401 for invalid/missing/expired tokens
- [ ] All tests pass

**Notes:**

---

### US-005: Create task model and POST endpoint [Priority: 2]
Create task data model and the endpoint to create tasks.

**Acceptance Criteria:**
- [ ] RED: Write tests for POST /api/tasks (authenticated, unauthenticated, missing fields)
- [ ] GREEN: Task model: id, title, description, status (pending/in_progress/done), userId, createdAt
- [ ] GREEN: POST /api/tasks creates task for authenticated user
- [ ] GREEN: Returns 401 when not authenticated
- [ ] GREEN: Returns 400 for missing required fields (title)
- [ ] All tests pass

**Notes:**
Depends on: US-004

---

### US-006: Implement GET tasks endpoints [Priority: 2]
List and detail endpoints for tasks.

**Acceptance Criteria:**
- [ ] RED: Write tests for GET /api/tasks (list) and GET /api/tasks/:id (detail)
- [ ] GREEN: GET /api/tasks returns tasks owned by authenticated user only
- [ ] GREEN: GET /api/tasks/:id returns single task if owned by user
- [ ] GREEN: Returns 404 for non-existent task or task owned by another user
- [ ] GREEN: List supports ?status=pending filter
- [ ] All tests pass

**Notes:**
Depends on: US-005

---

### US-007: Implement PUT and DELETE endpoints [Priority: 3]
Update and delete endpoints for tasks.

**Acceptance Criteria:**
- [ ] RED: Write tests for PUT /api/tasks/:id and DELETE /api/tasks/:id
- [ ] GREEN: PUT updates title, description, and/or status
- [ ] GREEN: DELETE removes the task
- [ ] GREEN: Both return 404 for non-existent or unowned tasks
- [ ] GREEN: Both return 401 when not authenticated
- [ ] All tests pass

**Notes:**
Depends on: US-006

---

### US-REVIEW-S2: Sprint 2 Review Gate [Priority: 4]
Verify complete CRUD API with authentication.

**Acceptance Criteria:**
- [ ] All Sprint 2 stories complete
- [ ] Full CRUD operations work for authenticated users
- [ ] Users can only access their own tasks
- [ ] All tests pass
- [ ] TypeScript compiles clean
- [ ] Test coverage >= 85% on all routes

**Notes:**

---

## Sprint 3: Polish and Edge Cases (~3 stories)

### US-008: Add input validation [Priority: 1]
Comprehensive input validation on all endpoints.

**Acceptance Criteria:**
- [ ] RED: Write tests for edge cases (empty strings, very long strings, invalid status values)
- [ ] GREEN: Title max 200 characters, description max 2000 characters
- [ ] GREEN: Status must be one of: pending, in_progress, done
- [ ] GREEN: Email must be valid format
- [ ] GREEN: Password minimum 8 characters
- [ ] GREEN: All validation errors return 400 with descriptive messages
- [ ] All tests pass

**Notes:**

---

### US-009: Add token refresh endpoint [Priority: 2]
Allow clients to refresh their JWT before it expires.

**Acceptance Criteria:**
- [ ] RED: Write tests for POST /api/auth/refresh (valid token, expired token, invalid token)
- [ ] GREEN: POST /api/auth/refresh accepts current valid JWT
- [ ] GREEN: Returns new JWT with fresh expiration
- [ ] GREEN: Returns 401 for expired or invalid tokens
- [ ] All tests pass

**Notes:**

---

### US-REVIEW-S3: Final Review Gate [Priority: 3]
Complete system verification.

**Acceptance Criteria:**
- [ ] All stories (US-001 through US-009) are marked complete
- [ ] All tests pass
- [ ] TypeScript compiles with zero errors
- [ ] Test coverage >= 90% on API routes
- [ ] No security vulnerabilities (passwords hashed, JWTs validated, ownership checked)
- [ ] API documentation exists (at minimum, a README with endpoint list)

**Notes:**

---
