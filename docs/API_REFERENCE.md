# API Reference — Taskpad

**Base URL:** `https://taskpad.duckdns.org`  
**Format:** All request/response bodies are JSON.  
**Auth:** `/api/tasks`, `/api/import/csv` and `/api/pad` take the user from the `taskpad_session` cookie set at the end of Google login (HttpOnly, signed, 30 days). `?user_id=` is ignored. `/api/pad` also accepts the MCP's `X-Service-Token` header plus `?user_id=`. No valid session → `401`.

---

## Health

### GET /api/health
Returns server status.

**Response**
```json
{ "status": "ok" }
```

---

## Authentication

### GET /api/auth/login
Initiates Google OAuth flow. Redirects the browser to Google's consent screen.

**Response:** `302 Redirect` → Google OAuth URL

---

### GET /api/auth/callback
OAuth callback endpoint. Called by Google after user grants consent. Checks `state` against the cookie set by `/login`, exchanges the code, upserts the user, sets the `taskpad_session` cookie and redirects to the frontend.

**Query params:** `code` (required), `state` (required)

**Response:** `302 Redirect` → `{FRONTEND_URL}` (no identity in the URL)

**Error:** `400` if `state` is missing or doesn't match, or the OAuth token exchange fails.

---

### GET /api/auth/me
The logged-in user: `{ "user_id", "email", "name" }`. `401` without a valid session.

---

### POST /api/auth/logout
Clears the `taskpad_session` cookie.

**Response**
```json
{ "status": "logged out" }
```

---

## Tasks

All task endpoints require the session cookie (see **Auth** above).

---

### GET /api/tasks
Returns all tasks for the authenticated user, grouped by status. Auto-expires stale tasks as a side effect before responding.


**Response**
```json
{
  "active":  [ Task, ... ],
  "done":    [ Task, ... ],
  "backlog":  [ Task, ... ],
  "expired": [ Task, ... ]
}
```

Each array is sorted by `order` ascending.

**Task object:**
```json
{
  "id":            "uuid-string",
  "title":         "Buy groceries",
  "category":      "gray",
  "due_date":      "2026-06-15",
  "status":        "active",
  "order":         0,
  "last_modified": "2026-06-08T10:00:00Z",
  "never_stale":   false,
  "days_stale":    2,
  "details":       "Markdown text",
  "added_by":      null,
  "linked_note_ids": []
}
```

| Field | Type | Notes |
|-------|------|-------|
| `id` | string | UUID |
| `title` | string | |
| `category` | string | `gray` \| `green` \| `yellow` \| `red` |
| `due_date` | string | ISO date string or `""` |
| `status` | string | `active` \| `done` \| `backlog` \| `expired` |
| `order` | integer | Position within its status group |
| `last_modified` | string | ISO 8601 UTC timestamp or `""` |
| `never_stale` | boolean | If true, task never auto-expires |
| `days_stale` | integer | Computed: days since `last_modified` |
| `details` | string | Markdown shown under DETAILS on the task screen (was `notes` before 2.4.3) |
| `added_by` | string or null | `null` = added on the page; otherwise the AI session name |
| `linked_note_ids` | string[] | Pad note ids linked to the task |

**Errors:** `401` without a valid session.

---

### POST /api/tasks
Creates a new task in `active` status.


**Request body:**
```json
{
  "title":    "Buy groceries",
  "category": "gray",
  "due_date": ""
}
```

| Field | Required | Default |
|-------|----------|---------|
| `title` | Yes | — |
| `category` | No | `"gray"` |
| `due_date` | No | `""` |
| `details` | No | `""` |
| `added_by` | No | `null` |
| `linked_note_ids` | No | `[]` |

Unknown fields (e.g. the old `notes`) are rejected with `422`. A `category` sent from the page becomes the sticky color; one sent with the MCP's `X-Service-Token` does not (2.4.3 T1).

**Response:** Task object (201 implied, returns 200)

**Errors:** `401` without a valid session.

---

### PATCH /api/tasks/{task_id}
Updates one or more fields on an existing task. Only fields included in the body are updated. `last_modified` is always updated on any change.


**Path params:** `task_id` (UUID)

**Request body (all fields optional):**
```json
{
  "title":      "Updated title",
  "category":   "red",
  "due_date":   "2026-06-30",
  "status":     "done",
  "never_stale": true,
  "details":    "Markdown text",
  "linked_note_ids": ["note-id"]
}
```

**Response:** Updated Task object

**Errors:** `401` user not found; `404` task not found or not owned by user.

---

### POST /api/tasks/{task_id}/reset-stale
Resets the stale counter by touching `last_modified` without changing any task content.


**Path params:** `task_id` (UUID)

**Response:** Updated Task object

**Errors:** `401`, `404`

---

### POST /api/tasks/reorder
Persists a new ordering for all tasks within a given status bucket.


**Request body:**
```json
{
  "status":      "active",
  "ordered_ids": ["uuid-1", "uuid-2", "uuid-3"]
}
```

**Response:**
```json
{ "status": "ok" }
```

**Errors:** `401`

---

### DELETE /api/tasks/{task_id}
Permanently deletes a task.


**Path params:** `task_id` (UUID)

**Response:**
```json
{ "status": "deleted" }
```

**Errors:** `401`, `404`

---

## Import

### POST /api/import/csv
Bulk-imports tasks from an uploaded CSV file. Existing tasks are not affected — all rows are inserted as new tasks.


**Request:** `multipart/form-data` with field `file` (`.csv` file)

**CSV format:**

Required column: `title`

Optional columns:

| Column | Default | Notes |
|--------|---------|-------|
| `category` | `gray` | `gray` \| `green` \| `yellow` \| `red` |
| `status` | `active` | `active` \| `done` \| `backlog` \| `expired` |
| `due_date` | `""` | Any string |
| `order` | `0` | Integer |
| `last_modified` | current time | ISO 8601 UTC |
| `never_stale` | `false` | `true`/`1`/`yes` → true |

- Headers are case-insensitive
- Excel/Google Sheets exports (UTF-8 BOM) are handled automatically
- Unknown columns are silently ignored with a warning

**Response:**
```json
{
  "imported": 12,
  "skipped":  1,
  "warnings": ["Row 3 ('Buy milk'): unknown category 'purple' — defaulted to 'gray'."],
  "errors":   ["Row 7: missing title — skipped."]
}
```

**Errors:** `400` (invalid file format, missing required column, empty file); `401` user not found.
