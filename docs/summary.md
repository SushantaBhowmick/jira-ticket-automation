# Pactap Jira Ticket Automation — Capabilities Summary

A Next.js web app and API for Pactap (`https://pactap-ecosystem.atlassian.net`) that lets each team member view their active sprint tickets, move a ticket step-by-step through its Jira workflow, and log work without leaving the app.

## 1. Per-User Setup & Authentication
- **Shared unlock gate (`POST /api/setup/unlock`)**: Verifies the server-only `SETUP_PASSWORD` environment variable using a timing-safe comparison before showing the Jira sign-in step.
- **Jira account verification (`POST /api/jira/session`)**: Requires a `@pactap.com` email and an Atlassian API token. Rejects browser session JWTs and verifies the credentials live against `GET /rest/api/3/myself`.
- **Browser-local storage**: Saves `{ email, apiToken, displayName }` only in `localStorage` (`pactap.jira.account`) and sends `x-jira-email` and `x-jira-api-token` headers on each API request. Server `.env` credentials remain an optional fallback for header-less API calls.
- **Route gating**: `/` is the setup screen and redirects signed-in users to `/dashboard`. `/dashboard` redirects unsigned users back to `/`.

## 2. Active Sprint Dashboard (`/dashboard` — Active sprint tab)
- **User-scoped active sprint (`GET /api/jira/sprint`)**: Reads the active `PP3` sprint via Jira Agile REST APIs using `assignee = currentUser()`.
- **Active work only**: Filters out tickets already in stage or production statuses (such as `Build Deployed - Stage ENV.` and `Build Deployed - PROD. DEV`).
- **Interactive ticket cards**: Search by key, summary, status, or issue type; filter by status chips with counts; refresh on demand; copy a ticket key in one click; or click a card / **Use ticket** to switch to the **Move ticket** tab and automatically fetch that ticket.

## 3. Ticket Inspection & Workflow Automation (`/dashboard` — Move ticket tab)
- **Read-only inspection (`GET /api/jira/tickets/[ticketKey]/inspect`)**: Shows summary, issue type, current status, time tracking (**Estimate**, **Logged**, **Remaining**), the matched workflow, and only the statuses that come after the current status.
- **Three configured workflows** (`src/workflows/normal.workflow.ts`):
  - **Development (`NORMAL`)**: `Marked for Development` → `In Progress` → `DONE - CODED & MERGED` → `Build Created - Dev. Env` → `Build Deployed - Dev. Env.` → `Under Testing - DEV. ENV` → `Testing Completed - DEV. ENV` → `Live - DEV. ENV` → `Build Created - STAGE ENV.` → `Build Deployed - Stage ENV.`
  - **Re-Open (`REOPEN`)**: `Re - Open` → `In Progress` → remaining development statuses (skips `Marked for Development`).
  - **Bug logged (`BUG_LOGGED`)**: `BUG LOGGED` → `Re - Open` → `In Progress` → remaining development statuses (skips `Marked for Development`).
- **Safe step-by-step transitions (`POST /api/jira/tickets/normal/execute`)**:
  - Walks one live Jira transition at a time up to the selected **Stop at** status (or the end of the workflow). Never moves backward and never hardcodes transition IDs.
  - Matches transitions by Jira destination name (`to.name`) and re-reads the issue after every transition to verify the new status.
  - **Preview (`dryRun: true`)**: Checks the next available transition and worklog eligibility without modifying Jira.
  - **Graceful stop**: If a transition is unavailable, stops at that step, preserves earlier steps, skips the worklog, and returns `availableTransitions`.

## 4. Worklog Logging
- **Optional time entry**: Leave hours empty to move a ticket without logging work, or log work without moving the workflow. Includes `1h`, `2h`, `4h`, and `8h` quick-select buttons, a calendar date picker, and an optional comment (formatted as Atlassian Document Format).
- **Execution order**: Writes the worklog only after every requested workflow transition succeeds.
- **Estimate handling**: Posts with `adjustEstimate=auto&notifyUsers=false` so logged hours add to time spent and reduce the remaining estimate, matching Jira's default behavior.
- **Duplicate protection**: Checks existing worklogs for the target calendar date (`Asia/Kolkata`) and skips creation if an entry with the same date, duration, and comment already exists.
- **Auto-reset**: Clears hours and resets the date to today after a successful update or when selecting a ticket from the sprint.

## 5. UX, Safety & API Endpoints
- **Feedback**: High-contrast bottom toast notifications for password unlock, account save (persisted across navigation), sprint load, key copy, ticket fetch, and status update; inline loading spinners during API calls; custom confirmation dialog before writing to Jira.
- **Reliability**: Never retries non-idempotent `POST` requests, retries `GET` once on short `429 Retry-After` responses, maps timeouts as uncertain (`504`), and redacts credentials from error messages.
- **Public health endpoint (`GET /api/jira/health`)**: Returns non-secret site configuration (`baseUrl`, `timeZone`, `worklogStartTime`) and the configured workflow lists.
