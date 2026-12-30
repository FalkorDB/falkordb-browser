# FalkorDB Browser — Features
FalkorDB Browser is a web UI for exploring, querying, and managing FalkorDB graphs.
It supports FalkorDB 4.x and 6.x deployments on Redis or Valkey.
It allows a developer to interact with graphs loaded to FaklorDB, explore how specific queries behave and review the current data model.


## Main features

### Graph exploration (Graph page)
- **Interactive graph canvas**
  - Visualize query results containing nodes/edges as an interactive graph.
  - Pan/zoom and interact with nodes and relationships.
  - Toggle visibility by **labels** and **relationship types**.
- **Node expansion**
  - Double-click a node to add its neighbors to the canvas.
  - Configure expansion row limits independently from ordinary query limits; the canvas
    warns when truncation is detected or a known database result cap is reached. If the
    database cap cannot be verified, truncation can go unnoticed.
- **Element search (in-canvas search)**
  - Search nodes/edges by:
    - node properties (string prefix match),
    - ids,
    - relationship type,
    - labels.
  - Jump/zoom to the match and select it.
- **Data / inspection panel**
  - Selecting an element opens a side panel for inspecting its properties.
  - Supports editing workflows (see “Data manipulation”).
- **Entity Creation Tools**
  - You can add a node and/or an edge to the current graph from the canvas view.

### Querying
- **Cypher query editor (Monaco)**
  - Editor-style experience for writing Cypher.
  - Keyboard shortcuts include:
    - Run: `Enter` or `Cmd/Ctrl + Enter`, in both the main and query-history editors
    - Insert newline: `Shift + Enter`
  - Includes Cypher keyword/function completion (based on the Browser’s built-in lists).
- **Results views**
  - **Graph view** for node/edge results.
  - **Table view** for tabular results.
- **Query metadata**
  - Metadata tab shows:
    - query metadata text,
    - explain plan (rendered as a nested tree),
    - profile output (rendered as a nested tree).

### Query history
- **Persistent query history** stored in browser `localStorage`.
- **History browser dialog**
  - Search and filter previous queries.
  - Filter by graph name.
  - Delete single queries, multi-select delete, or “delete all”.
- **Keyboard navigation in searchable lists** (graph selector and query history)
  - From the search box, `Tab` / `↓` highlight the next row and `Shift + Tab` / `↑` the previous one; `Enter` opens the highlighted row.
  - `Tab` past the last row moves on to the row actions, pagination and the next control; `Shift + Tab` walks back the same way and returns to the last row.
- **Per-query metadata**
  - Review metadata / explain / profile for past queries.

### Data manipulation (nodes/relationships)
- **Create node / create relationship** flows from the Graph UI.
- **Delete elements** (node or relationship) from the Graph UI.
- **Label editing** supported via API routes (the UI provides label management components).

### Graph management
- **Create graphs** from the UI.
- **Delete graphs** (supports deleting multiple selected graphs).
- **Duplicate graphs**
  - Create a copy of an existing graph (including data).
- **Graph names with spaces**
  - Names typed when creating, duplicating or renaming a graph are trimmed, and whitespace-only names are rejected.
  - Existing graphs whose names start or end with spaces are opened, queried and kept under their exact name.
- **Export graphs**
  - Download a `.dump` file via the Browser (`/api/graph/:graph/export`).
- **Upload data**
  - “Upload Data” dialog supports drag-and-drop file selection (Dropzone UI).
  - Supports these ingestion modes:
    - restore graph from a `.dump` export (replace contents) — **temporarily disabled** because of a FalkorDB `RESTORE` bug that can corrupt the target graph. The code is retained and gated by the `DUMP_RESTORE_ENABLED` flag (`lib/graphUpload.ts`); the Restore tab and the create-from-dump option are hidden, and the upload API rejects `.dump` files with a 403 while it is off. Set the flag back to `true` to re-enable.
    - import a `.csv` via FalkorDB-native `LOAD CSV` (the dialog detects the file's columns and prefills an editable `LOAD CSV [WITH HEADERS] FROM '…' AS row` query). The upload is streamed to a pluggable object store the database can reach — **S3 / R2 / MinIO** or **Vercel Blob** (presigned HTTPS, preferred for large files) or the **local** filesystem (`file://` from a shared `IMPORT_FOLDER`, or a signed-capability HTTPS serve) — chosen automatically from configuration (`CSV_STORAGE`). Large files stream with constant memory (size-capped by `CSV_MAX_FILE_SIZE_MB`).
      - **Large files on Vercel:** the serverless request body is capped at ~4.5 MB, so CSV uploads larger than that must be served by a self-hosted (non-Vercel-Functions) deployment. The store itself (S3 / Blob) streams without limit; only the browser→app leg is bounded on Vercel Functions.
      - **Network egress (SSRF):** any account that can run Cypher can also issue `LOAD CSV FROM 'https://…'` directly from the query editor, so the database can fetch arbitrary HTTPS URLs it can reach. This is treated as accepted risk (query-capable users are trusted); for untrusted multi-tenant deployments, restrict the database container's outbound network to the object store only.
      - **HTTPS-only fetch:** FalkorDB fetches the CSV itself and only accepts `https://` or `file://` URIs — plain `http://` is rejected ("Unsupported URI"). If the storage resolves an `http://` URL (e.g. a MinIO/S3 endpoint over http, or a non-HTTPS `CSV_SERVE_BASE_URL`) the import fails fast with a clear error instead of silently importing 0 rows. Use an HTTPS-reachable store, or the local `file://` mode.
      - **Large-file execution & timeouts:** the import runs as a single, atomic `LOAD CSV` query, so there is no row-by-row progress to report (the dialog shows an indeterminate "processing" state). The request streams a keep-alive heartbeat while the query runs so idle proxies/load balancers don't drop long imports. The Browser does **not** impose its own query timeout: FalkorDB runs the import to completion. To bound or abort a runaway import, configure the database's **`TIMEOUT_MAX`** (a per-query `TIMEOUT` alone does **not** abort write queries such as `LOAD CSV`). On serverless (Vercel Functions) the platform's max function duration bounds the request, so very large imports need a self-hosted deployment (or a raised function limit).
    - execute Cypher batch files (`.txt` / `.cypher`) statement-by-statement. `.txt` uploads first drop markdown code fences, full-line comments (`//`, `--`, `#`) and `:begin` / `:commit` wrappers, but never inside quoted literals or block comments, so multiline literal contents are preserved. `.cypher` files are split as-is.

### Graph Info panel
- **Memory Usage tracking** Exposes current memory utilization of the graph in MB.
- **Node Label tracking** View all node labels in the graph, control style visualization for labels. Click on a node label to trigger a query to visualize nodes from this label.
- **Edge Type tracking** View all edge types in the graph. Click on an edge type to trigger a graph query showing only nodes connected through this edge type.
- **Proerty Keys tracking** View all property keys in the graph. Click on a key to issue a query that shows nodes and edges where the property exists (not NULL).


### API documentation
- **Built-in Swagger UI** at `/docs`.
  - Loads the Browser’s OpenAPI spec from `/api/swagger`.
  - “Try it out” enabled.
  - Adds an `X-JWT-Only: true` header when calling endpoints from Swagger UI.

### Authentication & access control
- Uses **NextAuth** (credentials-backed) for authentication.
- UI capabilities are role-aware ([how roles are derived](docs/configuration.md#users-and-roles)):
  - **Read-Only** users cannot create graphs, and cannot run `LOAD CSV`: FalkorDB allows it
    in read-only mode, where it could read the database's import folder or fetch URLs.
  - **Admin** users can access database configuration and user-management sections in settings.

### Settings
The `/settings` area includes multiple sections:
- **Browser settings**
  - Query execution defaults and limits:
    - timeout
    - result limit
    - run default query on-load
  - User experience:
    - content persistence (auto-save/restore)
    - display-text priority (controls which node property is shown as the node caption)
  - Graph info refresh interval.
  - Tutorial replay.
- **DB configurations** (Admin)
  - View and update server configuration values.
  - Some runtime configs are intentionally read-only.
- **Users** (Admin)
  - List users and adjust roles.
  - Add and delete users.
  - Changing your own password signs you out and prefills the database connection. A password already accepted for your user is rejected without changing the user or signing you out. If a shared session ends while the change completes, the initiating tab reports the result without overwriting an edited form or explicit connection target. Existing TLS material is retained server-side in a five-minute, HttpOnly handoff, so enter only the new password; TLS secrets and the handoff reference are not placed in the URL or browser-readable page state. If automatic sign-out fails, sign out manually to continue with the same connection details. If you switch to another connection before the change completes, you stay signed in to it and a warning names the closed connection to add again with the new password. If FalkorDB rejects the ACL save, a warning says it failed; if the save cannot be confirmed (for example, the connection drops), the warning says it may already be saved.
- **Personal Access Tokens**
  - Generate tokens (with optional expiration).
  - Tokens are shown once at creation (copy-to-clipboard UX).
  - Revoke existing tokens.

### Optional “Chat” (English → Cypher)
If enabled, the Browser includes a **Chat panel** that streams responses from a text-to-cypher service.
- The UI sends messages to `/api/chat` and processes server-sent events.
- Chat configuration lives in Settings (model + secret key).
- The chat backend URL is controlled by `CHAT_URL`.

### Optional AI query assistance (Fix with AI, Optimize)
With an OpenAI, Groq, xAI, Ollama or LM Studio model configured in Settings:
- **Fix with AI** (error toast or editor quick fix) explains a failed query and suggests a corrected one. It can be cancelled while loading; stale replies never replace a newer result.
- **Optimize** analyzes the query with its `GRAPH.EXPLAIN` plan and the graph's indexes, without running it. An optional per-request goal (for example "reduce scans") steers the advice and is never saved.
- Suggested queries are only copied or inserted into the editor; they never run automatically.

## Common workflows
### 1) Run a query and visualize results
1. Go to **Graphs** and select a graph.
2. Write a Cypher query in the editor.
3. Run it.
4. Inspect results in:
   - **Graph** tab (interactive canvas), or
   - **Table** tab (rows/columns).
5. Use **Labels/Relationships toggles** to focus the canvas.

### 2) Inspect and edit an element
1. Click a node/edge in the canvas.
2. Use the **Data panel** to inspect properties.
3. Use create/delete actions as needed.

### 3) Use query history
1. Open **Query History**.
2. Filter by graph, search, and select a previous query.
3. Review **Metadata / Explain / Profile**.
4. Press **Ctrl+Enter** (or **Cmd+Enter** on macOS) to run a query in the
   history or main editor. The shortcut remains available after closing history.

### 4) Export a graph
1. Open graph management.
2. Select a graph.
3. Click **Export Data** to download a `.dump`.
