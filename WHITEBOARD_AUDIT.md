# WHITEBOARD AUDIT — full implementation record, performance profile & scaling analysis

Purpose: give an auditing agent (or engineer) an A–Z account of every file the whiteboard feature
touched, the exact algorithms/constants/protocols in each, an honest performance and storage-scaling
analysis, and a registry of every known bug, limitation and design decision.

- Written: 2026-11-20. **Updated same day with the post-review hardening pass (§20); inline sections
  revised to match the hardened code.** Original audit described the pre-hardening state.
- Stack: React 19 + Vite 7 + TS, Convex (real-time DB), Clerk auth (`ConvexProviderWithClerk`),
  Zustand, Tailwind v4 (oklch tokens, `.dark` class), shadcn/ui on **Base UI** (`render` prop,
  `nativeButton={false}` for link-buttons), lucide-react, sonner, react-router v7.
- Convex deployment: `https://energized-shepherd-633.eu-west-1.convex.cloud` (functions pushed).
  Plan tier not verified; scaling math below assumes Free/Starter class **S16** (16 concurrent
  queries / 16 concurrent mutations, 4 MiB/s mutation write throughput). Re-check if upgraded.
- Verify commands: `npx tsc -b --noEmit`, `npx eslint src convex`, `npx convex dev --once` (push),
  `npm run dev` then open `/dev/whiteboard` (DEV-only sandbox, no auth) or a class → Whiteboards tab.
- Convex limits cited from <https://docs.convex.dev/production/state/limits> (fetched 2026-11-20):
  doc ≤ 1 MiB; array ≤ 8192 elements; per query/mutation transaction: ≤ 16 MiB read, ≤ 16 MiB written,
  ≤ 32,000 docs scanned, ≤ 4,096 index-range reads (`db.get`/`db.query` calls), ≤ 16,000 docs written,
  ≤ 16 MiB return value; ≤ 1000 IO ops per function; query/mutation user-code ≤ 1 s;
  Storage $0.22/GB-mo and DB I/O $0.22/GB beyond 0.5 GB / 1 GB-mo (Starter); function calls
  $2.20/million beyond 1 M/mo; file storage $0.033/GB-mo, file egress $0.132/GB.

---

## 1. File inventory

### Created (whiteboard feature)
| File | Role |
|---|---|
| `convex/whiteboards.ts` | All 19 server functions + validators/helpers (post-hardening, §20) |
| `convex/crons.ts` | 60 s interval → `internal.whiteboards.gcPresence` (presence GC, §20) |
| `src/lib/whiteboard/types.ts` | Shared types, constants, clientId factory |
| `src/lib/whiteboard/geometry.ts` | Bounds/hit-test/simplify/paths/text-wrap math |
| `src/lib/whiteboard/render.ts` | Canvas drawing: elements, background, cursors, laser |
| `src/hooks/useWhiteboardStore.ts` | Zustand UI/tool state |
| `src/components/whiteboard/BoardCanvas.tsx` | Canvas engine: gestures, camera, rAF loop, editor overlay (~1092 lines) |
| `src/components/whiteboard/WhiteboardWorkspace.tsx` | Orchestrator: undo/redo history, layout, lock banner |
| `src/components/whiteboard/WhiteboardToolbar.tsx` | 12-tool rail (vertical md+, horizontal scroll mobile) |
| `src/components/whiteboard/WhiteboardTopBar.tsx` | Title/rename, undo/redo, follow, presence, lock, export, menu, dialogs |
| `src/components/whiteboard/StylePanel.tsx` | Ink/sticky colors, stroke width, font size, background |
| `src/components/whiteboard/PresenceBar.tsx` | Avatars + live count |
| `src/components/whiteboard/ZoomControls.tsx` | −/%/+/fit cluster |
| `src/pages/WhiteboardPage.tsx` | Convex adapter: queries, mutations + optimistic updates, error boundary |
| `src/pages/WhiteboardDev.tsx` | DEV-only sandbox with simulated collaborator |
| `src/components/classes/ClassBoards.tsx` | Boards grid tab: covers, badges, create/rename/delete |

### Modified (existing files)
| File | Change |
|---|---|
| `convex/schema.ts` | +3 tables: `whiteboards` (L95–109), `board_elements` (L114–142), `board_presence` (L147–167) |
| `src/pages/ClassDetail.tsx` | +`Presentation` icon import (L20), +`ClassBoards` import (L23), +`boards` TabsTrigger (L89–91), +TabsContent (L179–181) |
| `src/App.tsx` | +`WhiteboardPage` import (L16), DEV-gated lazy `WhiteboardDev` (L18–20), route `dev/whiteboard` outside auth (L40–51), route `classes/:classId/board/:boardId` inside `ProtectedLayout` but **outside** `MainLayout` (L56–59, fullscreen) |
| `src/index.css` | +`@layer utilities .wb-scroll` themed thin scrollbar (4px, `var(--border)` thumb, transparent track, `scrollbar-width: thin`) appended after base layer |

### Restored from branch `quiz-edit-ui` (pre-existing files missing from working tree; see §13)
`convex/quiz.ts`, `src/components/AppSidebar.tsx`, `AppTopbar.tsx`, `AppBreadcrumbs.tsx`,
`src/components/quiz/ChatInterface.tsx`, `QuizSettingsDialog.tsx`, `QuizSettingsPanel.tsx`,
`ReusableQuestionsEditor.tsx`, `ShareQuiz.tsx`, `src/components/ui/dropdown-menu.tsx`,
`src/pages/ClassDetail.tsx`, `ClassesDashboard.tsx`, `GenerateQuiz.tsx`, `QuizEditor.tsx`.
Minimal compile/lint fixes applied to restored/pre-existing code: `convex/quiz.ts` (removed unused
`optionCount` param + call site), `AppSidebar.tsx` (`.filter((c): c is NonNullable<typeof c> => c !== null)`
before `.slice`), `src/pages/QuizScores.tsx` (removed unused `Button`/`IconArrowLeft`/`navigate`),
and an unused lucide `Bot` import in the restored quiz UI (no `Bot` reference remains anywhere in `src/`).

### Temporary, already deleted
`whiteboard-test.mjs`, `wb-light-check.mjs`, `wb-test-shots/`, `wb-test-downloads/`;
`puppeteer-core` installed `--no-save` then removed via `npm prune`; lockfile side-effect reverted.

---

## 2. Architecture & sync protocol

Two independent channels over Convex:

1. **Commit channel (durable):** completed elements → `board_elements` rows via mutations
   (`addElements`, `moveElements`, `deleteElements`, `updateElementText`). Clients apply
   `withOptimisticUpdate` on the `getBoard` query cache so ink never flickers on pointer-up.
   `clientId` (client-generated, §5) dedupes server-side so retries/optimistic+confirm never double-insert.
2. **Presence channel (ephemeral):** cursors, cameras, in-flight strokes, laser → ONE upserted
   `board_presence` row per (board, user) via `updatePresence`. **Role-based client throttle (§20):**
   teacher 90 ms; student 120 ms while drawing/lasing, 1000 ms idle cursor; student cameras never
   sent. Heartbeat 25 s. Server TTL 45 s + 50 ms per-user rate limit (clear payloads exempt) +
   60 s GC cron. No per-point DB writes ever.

Rationale: per-point writes would cost ~60 mutations/s/drawer and invalidate every subscriber per
point; batching liveness into one patched row keeps writes O(users), not O(points). The role-based
throttle cuts a 30-student class from ~330 mutations/s to roughly teacher 11 Hz + active drawers
8 Hz + idle students 1 Hz (§20 math). Trade-off: remote live strokes arrive in ~90–180 ms chunks
(acceptable); idle student cursors update at 1 Hz (acceptable); each presence patch re-delivers the
whole presence list to subscribers (§15).

Consistency model: last-write-wins per element field; moves are additive deltas applied server-side
to current values (concurrent moves compose); text edits overwrite (no CRDT/OT — §16 B16).
Ordering: `getBoard` sorts by `createdAt` (stable sort; batch shares one `now`, so within-batch order
= index scan order). Optimistic additions use `now + i` (§10) which can differ from server order
within a batch (§16 B21).

Undo/redo is **client-local** (§8), keyed by `clientId` so it survives server id changes
(delete→re-add produces a new `_id`; history resolves ids at execution time).

Walkthrough — local pen stroke:
`pointerdown` creates gesture `{mode:"draw", base, points}` + `pendingRef` (local preview) →
`pointermove` appends points when moved ≥ 1.2/zoom world px, updates preview, schedules presence
`liveStroke` (RDP 2/zoom, capped 2000 numbers, rounded 0.01) → `pointerup` `finishDraw` runs
RDP 0.75/zoom → cap 1024 numbers → round 0.01, clears preview, `flushPresence({liveStroke:null})`,
`onCommit([input])` →
optimistic cache insert (`optimistic_<clientId>`) → server insert → query re-delivery replaces
optimistic doc (matched by clientId dedupe) → `onHistory({kind:"add"})`.

Walkthrough — remote stroke: drawer's presence patches carry `liveStroke` → viewers' `getPresence`
re-runs → `presencesRef` effect → `drawLiveStroke` each dirty frame → on drawer's pointer-up the
`liveStroke:null` flush and the `addElements` commit land; viewers swap live preview for durable
element (brief double-draw possible in the gap; same geometry, visually seamless).

---

## 3. Schema (`convex/schema.ts`)

### `whiteboards` (L95–109)
`classId: Id<classes>`, `title: string`, `createdBy: Id<users>`, `isLocked: boolean`,
`background: "plain"|"dots"|"grid"|"lines"`, `createdAt: number`, `updatedAt: number`,
`elementCount: v.optional(v.number())` (**added §20**; stored counter so the grid never scans
elements; optional so pre-counter boards self-heal on first write).
Index `byClassId ["classId"]`.

### `board_elements` (L114–142)
`boardId`, `clientId: string`, `type: 7-literal union`, `createdBy`, `createdAt`,
`color: string` (**validated §20: `/^(ink|#[0-9a-fA-F]{6})$/`**), `strokeWidth: number`, `opacity: number`,
optional `points: number[]` (flat `[x0,y0,x1,y1,…]`, **rounded to 0.01 client+server §20**), `x,y,w,h,x2,y2`,
`text`, `fontSize` (**validated §20: 8..200**).
Indexes: `byBoardId ["boardId"]`, `byBoardAndClient ["boardId","clientId"]` (dedupe lookup).
One row per committed element, forever (no compaction/archive — §15).

### `board_presence` (L147–167)
`boardId`, `userId`, `name`, `imageUrl?`, `color`, `role`, `tool`,
nullable-or-absent `cursor {x,y}`, `camera {x,y,zoom}`, `liveStroke {points,color,strokeWidth,opacity}`,
`laser {x,y}`, `lastSeen: number`.
Indexes: `byBoardId`, `byBoardAndUser`.
Null-vs-absent convention: client sends `null` to clear; server converts `null → undefined` in patch
(Convex deletes the field); `getPresence` maps absent back to `null` for the client type.
Rows are deleted by `leaveBoard` (clean unmount), `deleteBoard`, **and the 60 s `gcPresence` cron
(`convex/crons.ts`, §20) which sweeps rows with `lastSeen` older than 5 min** — crashed clients no
longer leave rows forever.

---

## 4. `convex/whiteboards.ts` — function-by-function

Constants (post-hardening §20): `PRESENCE_TTL_MS = 45_000`, `PRESENCE_MIN_INTERVAL_MS = 50`,
`PRESENCE_GC_MS = 5*60_000`, `MAX_BATCH = 100`, `MAX_STROKE_POINTS = 6000`
(numbers, i.e. 3000 points; under Convex's 8192 array cap), `MAX_ELEMENT_POINTS = 2048`,
`MAX_TEXT_LENGTH = 2000`, `DELETE_CHUNK = 400`, `COLOR_RE = /^(ink|#[0-9a-fA-F]{6})$/`.
`CURSOR_COLORS`: 12 hex colors; `colorForUser`: hash `h = (h*31 + code) >>> 0` mod 12.
Server helpers `round2`/`round2Points`/`quantizeElement` mirror the client (§6) so even a malicious
client cannot store full-precision floats.

Helpers:
- `requireUser` (L25): `ctx.auth.getUserIdentity()` → `users.byExternalId(identity.subject).unique()`;
  throws "Unauthenticated"/"User not found". 2 IO ops.
- `requireMembership` (L36): `class_members.byClassAndUser.unique()` → role; throws if absent. 1 IO.
- `requireBoardAccess` (L49): user + `db.get(boardId)` + membership → `{user, board, role}`. 3 IO.
- `assertCanDraw` (L57): locked && role ≠ teacher → throw.
- `elementInput` validator (L63–81) mirrors `ElementInput`; `validateElement` (L91–120):
  clientId ≤ 64 chars; strokeWidth ∈ [0.5, 64]; opacity ∈ (0, 1]; text ≤ 2000;
  stroke: points present, 4 ≤ len ≤ 6000, even, all finite;
  line/arrow: x,y,x2,y2 finite; rect/ellipse/sticky: x,y finite and w,h ∈ (0, 20000];
  text: non-empty after trim. **§20 added: `COLOR_RE` on color, `fontSize ∈ [8,200]`, committed
  stroke points ≤ 2048 numbers.** All coordinates quantized to 0.01 server-side.

| Function | Args | Auth | Behavior / invariants | IO ops (approx) |
|---|---|---|---|---|
| `listBoards` (query) | classId | member | boards byClassId; **per board: get creator only**; `elementCount` from stored counter (`?? 0`); **no element/presence scans (§20)**. Returns `{...board, elementCount, creatorName}` sorted `updatedAt` desc. Live badge moved to `listLiveCounts`. | 1 + 2·B |
| `listLiveCounts` (query, §20) | classId | member | per board: collect presence, filter TTL && `userId ≠ caller`; returns `[{boardId, liveCount}]`. Separate query so presence ticks never invalidate the boards grid. | 1 + B + scan P |
| `createBoard` | classId, title | **teacher** | title trim+slice 120, non-empty; insert `background:"dots"`, `isLocked:false`, `elementCount:0`; returns new Id | 4 |
| `getBoard` (query) | boardId | member | collect elements byBoardId, sort createdAt; returns `{board, elements, role, me}`. **Full-board payload every invalidation (§15 P1, still open).** | 3 + 1 + scan N |
| `renameBoard` | boardId, title | teacher | trim/slice/validate; patch title+updatedAt | 4 |
| `deleteBoard` | boardId | teacher | patch nothing; **schedules `purgeElements{thenDeleteBoard:true}` (§20)** → chunked deletes, no IO-cap throw. | 3 + 1 |
| `setLocked` | boardId, isLocked | teacher | patch isLocked (no updatedAt bump) | 4 |
| `setBackground` | boardId, background | teacher | patch background | 4 |
| `addElements` | boardId, elements[1..100] | member + canDraw | per element: validate → dedupe → insert `{createdAt: now+i, ...quantizeElement(el)}`; **patch `elementCount` += inserted** + updatedAt. | 3 + 2·E + 1 |
| `moveElements` | boardId, ids[≤100], dx, dy | member + canDraw | finite deltas; per id get/skip foreign/skip non-owner-non-teacher; patch shifted coords **rounded 0.01**; **`changed` flag → patch updatedAt/counter only if something moved (§20 B17)**. | 3 + 2·E + 1 |
| `updateElementText` | boardId, elementId, text | member + canDraw + owner-or-teacher | get/check/access/type; slice 2000; empty text on `text` → delete + **counter−1**; else **patch only if `text !== el.text` (§20 B17)**. | ~6 |
| `deleteElements` | boardId, ids[≤500] | member + canDraw | per id get/skip/delete; **patch `elementCount` −= deleted** + updatedAt. | 3 + 2·E + 1 |
| `clearBoard` | boardId | teacher | collect ids; **patch `{updatedAt, elementCount:0}` then `scheduler.runAfter(0, purgeElements{thenDeleteBoard:false})` (§20)** → chunked, cap-safe. | 3 + 1 + scan N |
| `purgeElements` (internalMutation, §20) | boardId, ids, thenDeleteBoard | internal | slice ≤400 ids, get+delete each (≈800 IO); reschedule remainder; when done schedule `purgePresenceAndBoard` if thenDeleteBoard. | ≤800/run |
| `purgePresenceAndBoard` (internalMutation, §20) | boardId | internal | take(400) presence, delete; reschedule if full page; else delete board row. | ≤400/run |
| `updatePresence` | boardId, tool, cursor?, camera?, liveStroke?, laser? | member | **validates liveStroke (even/finite/≤6000, COLOR_RE, width 0.5–256, opacity (0,1]) (§20)**; **rate limit: skip if `now − existing.lastSeen < 50 ms` unless payload is a clear (any null field) so ghosts can't stick (§20 B13)**; quantizes coords/points; upsert by byBoardAndUser. | 3 + 1 + 1 |
| `getPresence` (query) | boardId | member | collect byBoardId; filter **TTL 45 s** && userId ≠ self; map absent→null. | 3 + 1 + scan P |
| `leaveBoard` | boardId | user only | delete own presence row if exists. | 2 + 1 |
| `gcPresence` (internalMutation, §20) | — | cron 60 s | take(900) presence, delete `lastSeen < now−5 min`; reschedule if 900 rows; returns deleted count. | ≤900/run |

Server-side ownership matrix: create/rename/delete/lock/background/clear = teacher only;
add = any member when unlocked; move/delete/text = owner or teacher; presence = any member.
All enforced server-side; client `canDraw`/`canModify` are UX mirrors only.

---

## 5. `src/lib/whiteboard/types.ts`

Types: `ElementType` (7), `Tool` (12), `Background` (4), `ElementInput`, `BoardElement`
(= input + `_id, createdBy, createdAt` as strings), `Camera`, `Point`, `LiveStroke`, `PresenceUser`,
`BoardUser`, `PresencePayload` (all-optional partial), `CanvasApi`
(`zoomBy, resetZoom, fitContent, exportPNG`), `HistoryOp` union:
`{kind:"add", clientIds, snapshot}` | `{kind:"delete", clientIds, snapshot}` |
`{kind:"move", clientIds, dx, dy}` | `{kind:"text", clientId, before, after, snapshot}`.
Constants: `PEN_COLORS` = ["ink", #e03131, #f08c00, #f59f00, #2f9e44, #1971c2, #6741d9, #c2255c];
`STICKY_COLORS` = [#fff9b1, #d3f9d8, #d0ebff, #ffe3e3, #e5dbff]; `FONT_SIZES` S16/M24/L36;
`STICKY_SIZE = 180`; `MIN_ZOOM = 0.1`; `MAX_ZOOM = 8`.
`newClientId()` = `c_<Date.now base36>_<8 random base36 chars>` (collision-safe enough per board;
dedupe index is the real guard). `toElementInput(el)` strips server fields, copies only defined
optionals (used for history snapshots and optimistic re-adds).
"ink" is a sentinel resolved at render time (§7) so ink adapts to theme without rewriting docs.

## 6. `src/lib/whiteboard/geometry.ts`

- `distToSegment` (L11): clamped projection parameter, `Math.hypot` distance.
- `textLines` (L25): split "\n". `measureTextElement` (L29): **heuristic** width =
  max(20, maxChars·fontSize·0.58), height = max(fontSize·1.3, lines·fontSize·1.3). No canvas
  measurement → bounds can underestimate wide glyphs (CJK/emoji) → culling pop (§16 B14).
- `boundsCache = WeakMap<object, Bounds>` (L40); `elementBounds` (L42): stroke = min/max over points
  ± strokeWidth/2; line/arrow ± (strokeWidth/2+4); text via heuristic; rect/ellipse/sticky = x,y,w,h
  (sticky defaults 180). **Cache keyed by object identity**: Convex delivers new objects each query
  update → cache naturally invalidates on sync; stable between syncs → hits every frame.
- `boundsOverlap` (L77), `unionBounds` (L81).
- `hitTest` (L93): bounds reject first (tol), then stroke = per-segment `distToSegment` ≤
  tol+strokeWidth/2 (**O(points)**); line/arrow same; ellipse normalized-radius ≤ 1+reach/min(rx,ry);
  rect/text/sticky = interior grab.
- `simplifyPoints` (L123): **iterative Ramer-Douglas-Peucker (§20)** — `Uint8Array` keep-mask +
  explicit `[first,last]` stack, perpendicular-distance² vs tol²; keeps first+last. Replaces the old
  radial-distance decimation (fewer points at equal error, no recursion depth risk).
- `capPoints(points, maxNumbers)` (§20): uniform resample down to `maxNumbers`, preserving endpoints
  (commit ≤1024 numbers, live wire ≤2000).
- `round2` / `round2Points` / `quantizeElement` (§20): 0.01 world-unit grid on all coordinate fields;
  cuts JSON ~60–70% vs raw doubles, invisible at any zoom. Applied on commit AND on live wire AND
  server-side.
- `strokePath` (L142): Path2D; <4 numbers → tiny arc (dot); 4 → line; else quadratic curves through
  segment midpoints (smooth polyline) + final lineTo.
- `elementPath` (L166): stroke→strokePath; line/arrow + arrowhead (headLen = max(10, strokeWidth·3.2),
  spread π/7); rect `roundRect` r = min(8, w/4, h/4); ellipse; default empty Path2D.
- `wrapText`: word wrap via `ctx.measureText` per candidate; preserves empty lines; long single word
  overflows (renderer compresses via fillText maxWidth). **§20: render.ts wraps it in a WeakMap cache
  keyed by element identity + `font|maxWidth|text`, so it no longer runs per sticky per frame.**
- `anchorOf` (L239): stroke → first point; else x,y. Used for move-override reconciliation.
- `shiftElement` (L246): immutable copy with all coordinate fields shifted (used by dev harness;
  production optimistic move inlines the shift to preserve Convex doc types).

## 7. `src/lib/whiteboard/render.ts`

Tokens: `PAPER_LIGHT #faf9f6`, `PAPER_DARK #191a1f`, `INK_LIGHT #1e1e1e`, `INK_DARK #ecebe8`.
`resolveColor(color, dark)` maps "ink"; `isDarkTheme()` = `document.documentElement.classList.contains("dark")`
(read per draw frame; cheap).
`pathCache = WeakMap<object, Path2D>` (L18) — same identity-keyed semantics as bounds cache.
`wrapCache = WeakMap<object,{key,lines}>` (§20) + `wrapTextCached(el,ctx,text,maxWidth)` keyed
`${ctx.font}|${maxWidth}|${text}` — sticky wrap measured once per doc, not per frame.
`drawElement(ctx, el, dark, cache=true)` (L29): sets globalAlpha/lineCap/lineJoin;
text = fillText per line at 1.3·fontSize; sticky = shadowed roundRect (shadowBlur 10, offsetY 4) +
bottom shade strip + wrapped text (pad 14, lineHeight 1.35, maxLines floor((h−28)/(fs·1.35)),
ellipsis on last visible line, `fillText(..., maxWidth)` compresses overlong words);
others = `ctx.stroke(cachedPath|fresh)`.
`drawLiveStroke` (L90): rebuilds Path2D every call (no cache — points change each tick).
`drawBackground(ctx, cam, w, h, background, dark, dpr=1)`: fill paper; spacing 24 (lines 32);
**skip pattern if spacing·zoom < 9**; offsets = cam mod spacing; **dots (§20) = ONE cached
`createPattern` tile (device-pixel canvas, center dot) + `pattern.setTransform(DOMMatrix(1/dpr))` +
a single translated `fillRect`** — replaces ~2250 arc/fill calls/frame; tile cached by
`dark|dpr|spacing`; grid/lines = single batched path.
`drawRemoteCursor` (L153): arrow polygon + white outline; name pill (≤18 chars + …), 11px semibold;
pill flips left/up when it would overflow `viewW/viewH` (added in final fix pass).
`LASER_LIFE_MS = 650`; `pruneTrail` (L203) shifts expired head points; `drawLaserTrail` (L208):
per point radial-gradient glow (r·3) + core dot, alpha = 1−age (**gradient allocation per point per
frame — §14 hotspot #3**).

## 8. `src/hooks/useWhiteboardStore.ts`

Zustand store: `tool` (default "pen"), `color` ("ink"), `strokeWidth` 3, `fontSize` 24,
`stickyColor` (#fff9b1), `selectedId` null, `follow` false, `zoom` 1 + setters + `reset()`.
`setTool` clears `selectedId` unless switching to "select". `zoom` is a **display mirror** of the
canvas camera (canvas is source of truth; writes via `setZoom` on every camera change).
Global singleton → must be reset on workspace mount/unmount (§10 ordering fix).

## 9. `src/components/whiteboard/BoardCanvas.tsx` (engine)

Props: elements, presences, me, canDraw, background, onCommit/onMove/onDelete/onEditText/onPresence/
onHistory/onUndo/onRedo, apiRef. `propsRef.current = props` assigned during render (latest-callback
pattern; all handlers read through it).

Refs (L72–105): container/canvas/editorDiv/editorTa; camRef `{x,y,zoom}` (screen-space translation +
scale); sizeRef `{w,h,dpr}`; dirtyRef; elementsRef/presencesRef (mirror props via effects);
hiddenRef `Set<_id>` (locally erased/deleted awaiting sync); overridesRef
`Map<_id,{dx,dy,expectX,expectY,at}>` (optimistic move offsets); pendingRef (in-flight local element);
gestureRef (state machine below); pointersRef `Map<pointerId,Point>`; spaceRef; lastScreenRef;
localTrailRef/remoteTrailsRef/lastLaserRef (laser); initializedRef (first-fit guard);
presencePendingRef/presenceTimerRef (throttle); editor state + editorRef + editorCommittedRef.

Transforms: `toWorld(client) = (client − rect.left − cam.x)/cam.zoom`; `toScreen = world·zoom + cam`.

Presence throttle (§20): `schedulePresence(partial)` merges into pending; trailing delay is
**role-based** — teacher 90 ms; student 120 ms while a draw/laser gesture is active, else 1000 ms;
a newly-scheduled faster payload reschedules an existing slower timer. `flushPresence(extra)` cancels
and sends immediately (stroke-end, laser-end, pinch start). **`scheduleCamera()` is teacher-only**
(students never broadcast cameras; follow only tracks the teacher). Heartbeat **25 s** sends `{tool}`.

Camera: `applyZoom(nz, px, py)` (L153) clamps [0.1, 8], keeps screen point fixed:
`cam.x = px − (px − cam.x)·(nz/zoom)`; mirrors store zoom; **disables follow**; schedules camera.
`zoomBy` = center-anchored ×factor; `resetZoom` = 1; `fitContent` (L175) = union bounds of visible
elements, zoom = clamp(min(w/bw, h/bh)·0.85, 0.1, **2**), center; empty board → center at zoom 1.
`exportPNG` (L196): bounds+pad 60; scale = min(2, 4096/maxDim); offscreen canvas; **always light paper,
dark=false**; draws all non-hidden elements uncached; `toBlob` → object URL → sanitized filename
(`[^\w\- ]+` stripped) → click → revoke after 5 s; returns false when empty.

Gesture machine (`Gesture` union L39–47):
- down (L329): ignore button 2; `setPointerCapture` in try/catch (synthetic events); track pointer;
  **2nd pointer → pinch; if a draw gesture was in progress with ≥4 numbers, `finishDraw` commits the
  partial stroke first (§20 B18 palm-rescue)**, else discard; flush liveStroke:null.
  Pan if button 1 / hand / space; locked students' draw tools coerced to "hand".
  pen/highlighter → draw gesture (highlighter width ×3.5, opacity 0.35); shapes → shape gesture with
  degenerate preview (w/h 0.01); text/sticky → click gesture (editor opens on UP); select → topmost
  hit (`topElementAt`, tol 6/zoom, reverse order, honors overrides) → move gesture if `canModify`
  else pan; empty → deselect + pan; eraser → erase gesture + immediate `eraseAt` (tol 8/zoom,
  own-or-teacher only, hides locally); laser → trail push + presence.
- move (L452): always schedules cursor presence; eraser ring dirty; pinch → zoom from distance ratio
  anchored at start center world point; pan → cam = startCam + clientDelta; draw → append if
  ≥ 1.2/zoom, preview + liveStroke wire (simplify 2/zoom; if > 2000 numbers re-simplify 6/zoom);
  shape → shift-constrain (square for rect/ellipse, 45° snap for line/arrow), normalized x/y/w/h;
  move → overridesRef set with expect anchor + timestamp, moved flag after > 2/zoom; erase/laser as above
  (trail capped 60 points). Draw wire = RDP 2/zoom (6/zoom if >2000) → `capPoints(...,2000)` →
  `round2Points` (§20).
- up: pinch releases when < 2 pointers; draw → `finishDraw` (RDP 0.75/zoom → cap 1024 → round 0.01;
  single-point strokes padded +0.01), commit + history add + flush liveStroke:null; shape → commit
  only if > 3/zoom size;
  move → if moved: `onMove([id], dx, dy)` + history move (override kept until server anchor matches
  ±0.5 or 4 s timeout, L677–687); else drop override; erase → batch delete + history delete snapshot;
  laser → flush laser:null; click → openEditor(new-text at world / new-sticky centered).
- double-click (L656): topmost text/sticky + canModify → edit editor with before-text.

Editor (L257–313, JSX L1047–1089): textarea overlay positioned per frame via transform (L974–1002);
new-* modes clamped 8 px inside viewport (final fix pass); sticky mode sizes 180·zoom with 14·zoom pad;
text mode width max(160, 240·zoom); commit on blur or Ctrl+Enter, Esc cancels (committed flag prevents
double-commit); new-text/new-sticky create element only if non-empty; edit mode: empty text on `text`
→ delete + history delete, else onEditText + history text. Blur-commit means clicking canvas with
sticky tool active commits then opens a new editor (intentional, §16 D2).

Effects:
1. L672 elements sync: mirror; prune hiddenRef ids gone from server; reconcile overrides (anchor match
   ±0.5 or age > 4000 ms → drop); clear selection if element vanished; dirty.
2. presences sync: mirror; **prune remoteTrailsRef/lastLaserRef keys absent from presences (§20 B10)**;
   append remote laser points to per-user trails when position changed (cap 60); dirty.
3. L714 canDraw false + draw tool active → force "hand".
4. L721 resize: ResizeObserver; DPR = min(devicePixelRatio, 2); canvas pixel size = rect·dpr;
   first non-zero size → fitContent (or center) + presence camera; cleanup disconnects AND
   **resets initializedRef** so StrictMode's simulated remount re-fits and re-syncs store zoom
   (final fix pass; root cause of the old 100%-vs-actual desync).
5. L756 wheel: non-passive listener; ctrl/meta → zoom `exp(−deltaY·0.0022)` at cursor; else pan by
   deltaX/deltaY + follow off + camera presence.
6. keyboard (window): ignores INPUT/TEXTAREA/contentEditable **and any open
   `[role=dialog]|[role=alertdialog]|[role=menu]` (§20 B19)**; Space pan flag; Ctrl+Z / Ctrl+Shift+Z
   / Ctrl+Y; tool keys `v p h e l a r o t n q` (blocked for draw tools when locked); Delete/Backspace
   → deleteSelected; Esc deselect; `+`/`=` ×1.25, `-` ×0.8, `0` reset, `1` fit.
7. loop+api+heartbeat: publishes apiRef; **25 s heartbeat**; rAF rescheduled unconditionally every
   frame — idle frames run the callback (follow check, trail pruning, dirty test) but skip `draw`
   unless dirty (§14 idle cost, B8 still open); follow → **dt-based lerp
   `alpha = 1 − 0.84^(dt/16.7)` (§20 B9, frame-rate independent)** + store zoom mirror; trails prune →
   dirty while any alive; cleanup cancels rAF/heartbeat/presence timer, nulls apiRef.

`draw(now)` pipeline (L876–1003): setTransform(dpr) → drawBackground → save/translate/scale(cam) →
world-space: per element skip hidden, bounds (cached) shifted by override, **viewport cull**,
draw (override via ctx.translate) → pending preview (uncached) → remote liveStrokes → selection
dashed rect (#1971c2, 1.5/zoom, dash 6/4 per zoom) → restore → screen-space: remote cursors
(culled ±60 px, pill clamped) → local+remote laser trails → eraser ring (8 px) / laser dot (4 px) →
editor overlay DOM positioning/sizing.
Cursor CSS (L1021–1026): crosshair default; select default; hand/space grab/grabbing; text I-beam;
eraser/laser none (canvas draws its own).

## 10. `src/components/whiteboard/WhiteboardWorkspace.tsx`

History: `undoRef`/`redoRef` arrays of HistoryOp, cap 100 (shift oldest); `canUndo/canRedo` useState
mirrors updated by `bump()` (refs not read during render — lint rule). `resolveIds(clientIds)` maps
through current elements at execution time.
- undo: add→onDelete(resolved); delete→onCommit(snapshot); move→onMove(−dx,−dy); text→ if before empty
  delete else onEditText(before); if element gone and before non-empty → re-commit snapshot with before.
- redo: mirror image (add→commit snapshot; delete→delete; move→+dx; text→after or delete if empty).
- `record` pushes + clears redo + bump. Clear-board menu action resets both stacks.
Mount reset ordering (final fix): `useState(() => { store.reset(); return 0; })` runs during first
render (before child effects) + unmount-only cleanup effect — replaces the old mount `useEffect`
reset that ran AFTER BoardCanvas fit and clobbered the zoom mirror.
Follow auto-off when no teacher present (effect on [follow, teacherPresent]).
Layout: TooltipProvider → h-dvh flex col → TopBar → relative flex-1 container with
BoardCanvas + Toolbar + StylePanel + ZoomControls + student lock banner (amber pill, pointer-events-none).
`canDraw = !isLocked || isTeacher`; export via apiRef with success/empty toasts.

## 11. Peripheral UI components

- **WhiteboardToolbar**: TOOLS array (12, with `draw` flag); separators after index 4 and 10;
  md+ vertical left-center rail; mobile fixed bottom center, max-w 100vw−16, overflow-x auto +
  `wb-scroll`; disabled draw tools at 30% opacity when locked; tooltips with kbd (md+ only);
  `aria-pressed`, `role="toolbar"`.
- **WhiteboardTopBar**: h-14; back Link-button (`nativeButton={false}`); teacher-only inline rename
  (input maxLength 120, Enter/blur save, Esc revert); Locked badge; undo/redo buttons; follow button
  (students, teacher present, ≥sm; mobile via menu); PresenceBar; teacher lock toggle; export;
  menu (shortcuts dialog, teacher clear/delete with confirm Dialogs); shortcuts dialog
  `max-h-[80vh] overflow-y-auto wb-scroll`, 21 rows.
- **StylePanel**: bottom-center floating; ink swatches (8, ring on active), stroke range 1–24
  (`w-24 max-md:w-16`, live preview dot clamped 4–18 px, highlighter preview at 0.4 alpha),
  S/M/L font segment (text tool), 5 sticky swatches (sticky tool), teacher-only background segment
  (hidden on mobile); "View only" message when locked; mobile overflow-x auto + wb-scroll.
- **PresenceBar**: me + first 5 presences, −space-x-2 overlap, presence-color borders, teacher crown,
  green live dot on me, "+N" overflow, "N live" pill = presences.length+1 (≥sm).
- **ZoomControls**: −(×0.8) / `Math.round(zoom*100)%` (click = reset) / +(×1.25) / fit;
  md+ bottom-right; mobile fixed top-right below top bar.

## 12. `src/pages/WhiteboardPage.tsx` (Convex adapter)

Queries: `getBoard`, `getPresence`. Mutations with optimistic updates on `getBoard` cache:
- addElements: skip clientIds already present; append docs `_id: "optimistic_<clientId>"`,
  `_creationTime: now`, `createdBy: me._id`, `createdAt: now+i`.
- moveElements: inline field shifts (points/x/y/x2/y2) preserving doc type.
- deleteElements: filter out ids.
- updateElementText: map text; filter out text elements whose new text is empty (mirrors server delete).
Convex rolls optimistic cache back automatically if the mutation rejects; each callback `.catch`
shows a sonner toast. Plain mutations: rename/setLocked/setBackground/clear/deleteBoard (navigate back
on success)/updatePresence (injects `tool` from store)/leaveBoard.
`leaveBoard` fired in unmount cleanup keyed [boardId] (StrictMode double-mount deletes then heartbeats
re-create — harmless). `useMemo` workspace with full dep list. Loading spinner while `data === undefined`.
`BoardErrorBoundary` (class component) catches render throws (incl. Convex query errors) →
"board unavailable" + back link. **No distinction between deleted-board and transient network error
(§16 B22).**

## 13. `src/pages/WhiteboardDev.tsx`, integration, git state

Dev harness: DEV-only route (App L18–20, `import.meta.env.DEV` + lazy → tree-shaken in prod).
Seeds 8 elements (title/subtitle texts, rect, ellipse, arrow, sticky, 122-number sine stroke, caption).
Simulator: 100 ms interval; orbiting cursor; 12 s cycle draws a green live stroke during t%12 ∈ [6,8)
then commits it at ≥8 (respects lock via lockedRef synced in effect); me = teacher "Shayekh (You)".
Local-state handlers mirror production semantics (ids `local_<clientId>`, shiftElement moves,
empty-text delete). onPresence no-op. Delete-board shows info toast.
ClassBoards: `listBoards` query (stored elementCount) **+ separate `listLiveCounts` query (§20)** so
presence ticks don't invalidate the grid; skeleton grid while loading; 6 gradient covers cycled by
index + per-board SVG dot pattern; live/locked badges (live excludes self); timeAgo/elementCount/
creator meta; teacher create dialog (navigates to new board), rename/delete dialogs; empty states
per role; card click navigates. ClassDetail/App/css changes as inventoried in §1.
**Git state (corrected §20):** the earlier "master → missing object c22d470d / bad object HEAD"
warning was a TRANSIENT read error, not repo corruption. Re-verified: `git cat-file -t c22d470d…` =
`commit`, HEAD = merge commit `c22d470`, `git fsck` reports only dangling objects, `git status`/`log`
work. **No repair was needed and no refs were modified.** The 14 files restored from `quiz-edit-ui`
(1e44b39) via `git show` remain as working-tree content. The unused lucide `Bot` import removal in
`src/components/ui/ai-prompt.tsx` is this session's own lint fix, not user work.

## 14. Client performance profile (honest)

Per dirty frame, in cost order (post-§20):
1. **Dots background: FIXED (§20)** — single cached pattern tile + one transformed fillRect
   (was ~2250 arc/fill calls/frame). Now O(1) path ops regardless of viewport/zoom.
2. **Sticky text wrap: FIXED (§20)** — WeakMap cache keyed by element identity + font/width/text;
   measured once per doc, not per frame.
3. **Laser gradients**: radial gradient allocated per trail point per frame (≤60 pts/trail).
   Acceptable (short-lived) but alloc-heavy; could pre-render a sprite.
4. Elements: cached Path2D + cached bounds + viewport culling → only visible elements stroked;
   stroke cost O(visible points), and points are now RDP-simplified + capped (§20) so per-stroke
   point counts are far lower than before.
5. Hit-testing (select/eraser): O(N) elements × O(points) per pointer event, no spatial index
   (§15 P5, still open). Eraser at 120 Hz on a 1000-stroke board is the worst case.
Idle: rAF callback still runs every display frame (follow check + prune + dirty test, ~µs) but no
canvas work; loop never sleeps (§16 B8, still open). Memory: WeakMap caches die with docs;
remoteTrails/lastLaser now pruned on presence sync (§20 B10); presence rows GC'd server-side (§20 B11).
DPR capped 2; export capped 4096 px; no offscreen main-thread blocking beyond export `toBlob`.

## 15. Network & storage scaling — verdict and redesign plan

### Write amplification (per active drawer, post-§20)
- Presence: teacher ≤ ~11 mutations/s; student ≤ ~8 Hz while drawing, **1 Hz idle cursor**; each
  patching ONE row carrying the liveStroke array (RDP 2/zoom, capped 2000, **rounded 0.01** → ~0.5–2 KB).
- Commit: 1 mutation per stroke/shape/text (batch ≤100 for eraser); rows now RDP+capped+rounded.
- Heartbeat: 1 mutation / **25 s** / viewer (was 4 s).
- Server rate limit 50 ms/user rejects spam; clear payloads exempt.
- **Read amplification:** every presence patch re-runs `getPresence` for all V−1 subscribers; every
  element commit re-runs `getBoard` for all V subscribers with the **FULL element list** (P1 open).
- **`listBoards` coupling: FIXED (§20)** — grid reads only boards + creator; live badge is a separate
  `listLiveCounts` query, so presence ticks no longer re-collect all elements of all boards.

### Storage math (post-§20 quantization)
Coordinates are now **rounded to a 0.01 grid** client+server → JSON ≈ 6–8 chars/number (was ~18).
Strokes are RDP-simplified (0.75/zoom) and **capped at 1024 numbers** on commit. A typical 2 s stroke
now ≈ 30–120 kept points = 60–240 numbers ≈ **0.4–1.9 KB/row** (was 3.6–12.6 KB) — roughly a 60–80%
reduction, ×3 index copies priced. 500 strokes ≈ 0.2–1 MB/board (was 2–6 MB).
Read amplification remains the dominant I/O cost (P1 open): 31 subscribers × ~0.5 MB board ≈ 15 MB
delivery per commit (was ~93 MB). Better, but a busy 30-student board still burns I/O; chunked
`getBoard` (P1) is the remaining structural fix.

### Hard Convex caps (post-§20)
- `clearBoard`/`deleteBoard`: **FIXED (§20)** — scheduler-chunked `purgeElements`/`purgePresenceAndBoard`
  at ≤400 deletes/run (≈800 IO) stay under the IO-op cap regardless of board size. NOTE: the exact
  binding cap (1000 IO-ops vs index-range interpretation) was NOT empirically re-seeded; chunking is
  cap-agnostic insurance, safe under either reading.
- `getBoard`: > 16 MiB elements → transaction read/return cap → board unopenable. Now reached only at
  much higher element counts (smaller rows); P1 chunking still the structural fix.
- `listBoards`: **FIXED (§20)** — O(boards), no element/presence scans.
- `addElements` points ≤ 2048 committed / ≤ 6000 wire < 8192 array cap: OK. Doc 1 MiB: OK.
- S16: 16 concurrent mutations; role-throttled presence (§20) keeps a 30-student class well under
  the old ~330 mutations/s; simultaneous drawers still share 4 MiB/s throughput.

### Verdict (post-§20)
With presence throttling + GC + rate limit, decoupled grid, quantized/RDP/capped rows, and chunked
bulk deletes, the design is comfortable for **a full class of ~30 with a few simultaneous drawers**
and a few hundred elements/board. **Everyone drawing at once still needs a dedicated realtime layer**
(PartyKit/Liveblocks/DOs/Yjs) — Convex presence fan-out is the ceiling. Storage is now compact-ish
but every stroke is still a permanent row (no compaction/archive).

### Ranked redesign plan — status after §20
- **P0 — decouple `listBoards`: DONE (§20)** stored `elementCount` + separate `listLiveCounts`.
- **P1 — stop full-board refetch: OPEN.** chunk docs / viewport-subscribed `getChunk`, or paginated
  `getBoard` + bounds overview. Remaining structural bandwidth fix.
- **P2 — shrink rows/wire: DONE (§20)** round 0.01 client+server, RDP, capPoints.
- **P3 — CPU: DONE (§20)** pattern-tile dots + wrapText WeakMap cache. On-demand rAF still OPEN (B8).
- **P4 — bulk ops within caps: DONE (§20)** scheduler-chunked purge (400/run).
- **P5 — spatial index for hit-test: OPEN (B7).** uniform grid hash rebuilt on sync.
- **P6 — lifecycle: DONE (§20)** GC cron 60 s / 5 min; server rate limit 50 ms. Compaction/archive
  ("flatten old ink" to PNG) still OPEN.

## 16. Bug & limitation registry

OPEN (severity, cause, fix sketch):
- B2 P1 `getBoard` full payload per commit per subscriber (§15). Fix P1 (chunking).
- B7 P2 O(N·P) hit-test/eraser, no spatial index (§14). Fix P5.
- B8 P3 rAF never idles (§9 loop). Fix: on-demand rAF.
- B14 P3 text bounds heuristic (0.58·fontSize/char) can mis-cull wide glyphs at viewport edge.
  Fix: measure once per doc via offscreen ctx, cache in WeakMap.
- B15 P3 undo/redo local-only; ops whose targets were remotely deleted become no-ops but still occupy
  stack slots. Acceptable for v1 (review concurs); document or make ops tolerant/compacting.
- B16 P3 concurrent text edits last-write-wins (no merge). Accept for v1; document.
- B22 P3 error boundary shows "unavailable" for transient network errors too. Fix: retry button /
  error-type discrimination.

FIXED in the post-review hardening pass (§20, verified by typecheck+push+regression re-run):
- B1 `listBoards` coupling → stored `elementCount` + separate `listLiveCounts`.
- B3 unrounded floats → `round2`/`quantizeElement` client+server.
- B4 clear/delete IO-cap → scheduler-chunked `purgeElements`/`purgePresenceAndBoard` (400/run).
  (Cap claim not empirically re-seeded; chunking is cap-agnostic.)
- B5 dots per-dot arc → cached pattern tile + single fillRect.
- B6 sticky wrapText per frame → WeakMap wrap cache.
- B9 follow-lerp frame-rate dependence → dt-based alpha `1−0.84^(dt/16.7)`.
- B10 departed-user trail/laser maps → pruned on presence sync.
- B11 no presence GC → `gcPresence` cron 60 s / 5 min TTL sweep.
- B12 color/fontSize validation → `COLOR_RE`, fontSize 8..200, committed points ≤2048.
- B13 no presence rate limit → server 50 ms/user with clear-payload exemption.
- B17 no-op updatedAt patches → `changed` flag in moveElements / text-equality in updateElementText.
- B18 pinch discards mid-stroke → `finishDraw` commits partial stroke on 2nd-pointer transition.
- B19 shortcuts fire in dialogs → keydown guard on `[role=dialog|alertdialog|menu]`.
- B20 grid liveCount includes self → `listLiveCounts` excludes caller.
- B21 optimistic vs server batch order → server `createdAt: now+i` matches optimistic.
FIXED in earlier final pass (verified by re-run): zoom-display desync on load (StrictMode effect
ordering — workspace reset moved to first-render initializer + canvas initializedRef reset in
cleanup); editor overlay clipping (viewport clamp) + unstyled hint bar (themed w-fit pill); remote
cursor pill overflow (flip inside viewport); mobile style-panel slider clipping (`max-md:w-16`);
default scrollbars on scrollable board surfaces (`wb-scroll`).
BY DESIGN (not bugs): sticky-tool blur-commit then new editor (D2); export always light paper;
eraser/move/delete restricted to own elements for students; single selection (no marquee/multi-select,
no resize/rotate handles, no copy/paste, no images, no offline mode, no per-user saved camera).

## 17. Security & validation review

AuthN via Clerk identity → users row on every function; authZ matrix in §4 (teacher-only ops enforced
server-side; ownership enforced per element). Locked boards: students blocked from add/move/delete/text
server-side; presence still allowed (cursor/laser) — intended.
Input validation: §4 validateElement + batch caps + text/title/tool length caps. **§20 closed B12
(color charset, fontSize range, committed point cap) and B13 (server presence rate limit).**
XSS surface: element `color` reaches canvas fillStyle/strokeStyle (invalid values ignored by canvas)
and React `style.background` on the sticky textarea (property assignment, not innerHTML) → no script
execution path; no dangerouslySetInnerHTML anywhere in whiteboard code. Export filename sanitized.
Presence `name/imageUrl` come from server users row, not client args. Dev route gated by
`import.meta.env.DEV` (absent from prod bundle) and sits outside auth intentionally (sandbox only).
No secrets in client code; `.env.local` never printed during development.

## 18. Test evidence & reproduction

Headless Edge (puppeteer-core, `--no-save`, executable
`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`) against `/dev/whiteboard`,
1440×900 and 390×844. **Post-§20 suite: 17 checks, ALL PASS, `consoleErrors: []`, `lightErrors: []`:**
load, zoomConsistency (fit→×1.25→fit), penStroke, undo, redo, eraser, rect, textEditor (Ctrl+Enter),
stickyEditor (Esc), **pinchRescue** (real mouse partial stroke + synthetic 2nd PointerEvent → ink
persists), **dialogGuard** (open shortcuts dialog, press `r`, tool stays Pen), **dotsRender**
(pattern-tiled dots still paint), rename (Ctrl+A select-all → "Renamed Board"), export (download
observed: `Renamed Board.png`), mobileOverflow, mobileDraw, lightPaper (pixel = (250,249,246)).
Screenshots reviewed: `final-dark.png` (renamed title + test rect + "Hello board" + pinch-rescue
stroke + export toast), `light.png` (light paper/ink/dots correct).
Harness gotcha fixed this pass: `getImageData` is canvas-LOCAL; the pixel sampler must subtract the
canvas bounding-rect origin (topbar ≈56 px) or every draw assertion samples below the ink (false
negatives). Zoom assertion tolerates ±1% display rounding.
NOT browser-tested: **authenticated multi-user Convex sync** (Clerk sign-in unavailable in harness) —
the dev sandbox is local-state only, so "sync works" remains UNVERIFIED end-to-end. Server functions
typechecked+pushed; optimistic logic reviewed; auditor MUST exercise two real signed-in sessions.
Rebuild recipe: `npm i --no-save puppeteer-core`; launch headless Edge; page.goto dev route;
dispatch PointerEvents on canvas (setPointerCapture throws on synthetic ids — engine try/catches);
read zoom via the % button text; cleanup with `npm prune` afterwards.
Manual checklist: two browsers same board (stroke/cursor/laser/follow/lock), teacher lock while
student draws (toast + view-only), undo across remote delete, export empty board (info toast),
mobile pinch/pan/scroll strips, dark/light ink adaptation, presence GC after killing a client.

## 19. Auditor checklist

1. `npx tsc -b --noEmit` and `npx eslint src convex` clean.
2. Push functions (`npx convex dev --once`) — schema indexes match §3; cron registered (§20).
3. Verify §4 auth matrix by calling mutations as student/teacher/non-member (expect throws).
4. B4 is FIXED by chunking; to confirm cap-safety, seed >1000 elements and call clearBoard → expect
   success via scheduled purges (not an IO-cap throw). Not empirically re-seeded this pass.
5. Measure B2 (still open): DevTools network WS frames during one stroke on a 300-element board, 2 clients.
6. B5/B6 FIXED; profile to confirm dots/wrap no longer dominate while drawing with 10 stickies visible.
7. Presence TTL/GC: kill a client (no leaveBoard) → hidden after 45 s, row deleted by cron within ~5 min.
8. Remaining work: P1 (chunked getBoard), P5 (spatial hit-test), B8 (idle rAF), B22 (error retry),
   then product features (assignment-template boards, per-student copies, submit/lock, image import).
   Re-run §18 suite after each.

---

## 20. Post-review hardening pass (2026-11-20) — changelog

External review verdict addressed: architecture sound for demo but not production-ready for 30
students; dominant cost = presence written to Convex; testing gap = single-user sandbox only.
Implemented review Part-4 steps 1–6 + small bugs; steps 7 (real multi-user test) partially done
(single-user regression re-run; authenticated multi-user STILL unrun), 8 (product) and 9 (chunked
loading) deferred.

1. **Git (step 1):** investigated, NO repair needed — repo healthy (§13). No refs touched.
2. **Presence cost (step 2):** role throttle (teacher 90 ms / student drawing 120 ms / student idle
   1000 ms), student cameras never sent, heartbeat 4 s→25 s, server TTL 12 s→45 s, server rate limit
   50 ms/user with clear-payload exemption, `gcPresence` cron 60 s deleting rows >5 min
   (`convex/crons.ts`). 30-student class: ~330 mutations/s → roughly teacher 11 + drawers 8·k +
   idle 1·(30−k) ≈ 40–120/s depending on active drawers; idle-only class ≈ 30/s + heartbeats.
3. **listBoards (step 3):** stored `elementCount` (optional, self-heals on first write via one
   collect); grid no longer scans elements/presence; new `listLiveCounts` query (excludes self)
   drives the live badge so presence ticks don't invalidate the grid.
4. **Row/wire shrink (step 4):** `round2`/`round2Points`/`quantizeElement` client+server; radial
   simplify → iterative RDP; `capPoints` (commit 1024 / wire 2000 numbers); server validates
   color/fontSize/point-cap.
5. **Bulk ops (step 5):** `clearBoard`/`deleteBoard` → `scheduler.runAfter` → `purgeElements`
   (≤400 deletes/run) → `purgePresenceAndBoard` (≤400/run) → board delete. Cap-safe at any size.
6. **CPU (step 6):** dots via cached `createPattern` tile + `DOMMatrix(1/dpr)` + single fillRect;
   `wrapTextCached` WeakMap; dt-based follow lerp; remote trail/laser pruning; no-op updatedAt skips.
7. **Small bugs:** B18 pinch commits partial stroke; B19 keydown guarded while dialog/menu open;
   B10/B17/B20/B21 as registry.
8. **Verification:** `npx convex codegen`, `npx tsc -b --noEmit`, eslint on changed files all clean;
   `npx convex dev --once` pushed ("Convex functions ready"); `npx convex run whiteboards:gcPresence`
   smoke = 0; 17-check headless regression ALL PASS, zero console errors (§18).
9. **Deliberately NOT done:** spatial hash (P5/B7), idle-rAF (B8), chunked getBoard (P1/B2),
   compaction/archive, product features (step 8), dedicated realtime layer for 30 simultaneous
   drawers. Undo remains client-local (acceptable for v1 per review).