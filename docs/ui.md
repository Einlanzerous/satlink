# UI: the Overview board (SATL-29) and the Practices board (SATL-36)

The client (`client/`, Vue 3 + Vite) draws `GET /api/overview` (`docs/api.md`, types in
`shared/src/overview.ts`). The board invents nothing: every number is a `value` reading, and every
other kind (`unprobed`, `not_wired`, `unavailable`) is drawn as itself.

## Pieces to reuse (the Service board, SATL-47, imports these)

- `src/api/client.ts`: `apiGet(path, parse, query)` returns `{ ok, data } | { ok: false, error }` where
  `error` is `unauthorized` (403 or 401), `signin` (a redirect, which is not followed), `not_found` (404),
  `server` (5xx), `network`, `config` (a refused API base) or `invalid` (any other status, bad JSON,
  or a body `parse` refuses). `getOverview(env)` is one use of it. Base URL: `VITE_API_BASE`, default `/api`.
- `src/composables/usePolled.ts`: polling (30 s), retries and the shown `notice` ("Connection loss"),
  pause while the tab is hidden; a key change drops the old data and aborts the old request, and an
  answer for a superseded key (or after unmount) is dropped.
- `src/api/overview-shape.ts`: the structural check on what the board reads; a body that fails it is
  the "unreadable" state, never a half-drawn board.
- `src/components/ReadingView.vue` with `src/lib/reading.ts`: one reading of any kind. The `value`
  slot draws a measurement; `describeReading` ends in a `never` check, so a new kind in the shared
  types does not compile until it is handled. `StatusChip`, `DayCells`, `MeterBar`, `TrendLine`,
  `Card`, `KpiTile` and `lib/format.ts` are the small parts.

## What the board does

- Prod is the working view and the default (SATL-115). The boards only ever request `env=prod`. Dev
  draws a "Dev is under development" notice and no readings; Both draws the same notice above prod's
  data. Nothing shows prod under a dev label. A 403 still draws "Access required" on every choice.
  SATL-136 brings dev back; the API still answers `dev` and `both`.
- The banner's tone is `Banner.severity`, never derived from counts. Stale data keeps its value and
  gets a "stale, as of" mark.
- A failed refresh keeps the last good data; once flagged it is marked "may be out of date"
  ("Connection loss"). With no data yet, a flagged board shows words and no board.
- p95 says "Traefik-routed only" in its column header (on a narrow card, in a line above the rows) and
  prints the API's full `coverage` text under the table (SATL-138, "The services table").
- The header has the design's "Last 24 h" picker and "Ask Relay" (SATL-141,
  `components/OverviewActions.vue`). Only 24 h is read, so the other ranges are listed disabled (SATL-144);
  "Ask Relay" opens the Ask placeholder (SATL-8), not the design's floating panel.
- The Services healthy tile's note takes the tile's width, with the trend line under it (SATL-151; the design
  puts them side by side).
- Cut on purpose: the Users column, the incident link, the alerts
  list, the GPU 24 h chart. The KPI row is the design's four tiles (Services healthy, Active users, Open alerts, Dev ahead of prod).
  Below the services and the box, `OverviewPanels.vue` draws the design's Practice coverage and Evals panels
  (SATL-110). Each coverage row is a label, an 8 px bar and a mono `n/of`, the board's per-column figures for
  the same scan; `lib/coverage.ts` is the one place a row is interpreted (exhaustive over its kind): the bar is
  green when every applicable repo has the practice, blue above 70%, otherwise warn (the `--state-*` and
  `--accent` tokens). A column with no figure draws words (not defined and who decides, no check yet,
  unreadable, n/a) and no bar. A stale scan keeps its rows with a "stale, as of" mark; unavailable and not
  wired draw words and no row. The Alerts panel is not built.
  The Evals panel (`EvalsPanel.vue`, SATL-164) draws the PR reviewer's last 7 days from
  `panels.evals` through `ReadingView`: PRs reviewed, the single-clean-pass and turn-budget-exhausted
  shares each beside its count, median tokens per PR (attributed rows only) and the calls that carried no
  PR. Departures from the design's "Evals, latest run" panel: the heading is "Evals" (there are no runs),
  and there are no per-harness scores or sparklines (no harness exists).

## The Practices board (SATL-36)

`views/PracticesBoard.vue` draws `GET /api/practices` through the same `apiGet` and `usePolled` (every 5 minutes,
`PRACTICES_POLL_MS`: the scan is daily) and the same failure words (`lib/api-errors.ts`, shared with the Overview).
`api/practices-shape.ts` is its boundary check. Pure rules are in `lib/practices.ts`; `lib/state-spec.ts` is the one
glyph, label and tone table for every state (`StatusChip` and `PracticeMark` both read it).

- Every state has its own glyph and words, never colour alone: present ✓, stale !, missing ✕ (the only red),
  not applicable –, unreadable ? (neutral, dashed), undefined ○, not implemented ◇, and "not in this scan" ⋯ for a
  practice the scan stored no entry for. Unreadable, undefined and not-in-scan are never a gap.
- A gap is a `missing` or `stale` cell in a defined column. "Has a gap" and "Services only" are client filters, counts
  included. A selection the filter hides is dropped.
  "Unreadable" is a fourth filter (a repo with an unreadable defined cell, also marked "? unreadable" in the grid): such a repo
  is neither covered nor a gap, so it has its own way to be found. The panel count says what is not known
  ("5 of 7 present, 1 not known", "Nothing could be read for this repo"), never a smaller denominator.
- A `not_defined`/`not_implemented` column is drawn as that for every row (header note names `decidedBy`).
- KPIs: no trend number without a trend: `short_history` reads "N of 30 days of history", `no_baseline_in_window` reads
  "history has a hole where the 30-day baseline should be". Biggest gap names its column's unreadable cells.
- The gap panel lists every defined cell that is not present, with the scan's evidence and the registry's fix and a
  copyable path (fix only for missing or stale; an unreadable cell is "not known").
- `unavailable` is said by reason (no scan yet, scanner unavailable, scanner error); `not_wired` names its ticket;
  `scan.stale` and `scan.datedInFuture` are a banner above the KPIs.
- Cut on purpose: the design "Draft a ticket for these" button. The grid scrolls inside its own container with the
  repo column pinned.

The tab icon is the sidebar mark (`client/public/satlink-mark.svg`, with a 32 px PNG fallback and a 180 px touch icon for Android and Windows; there is deliberately no apple-touch-icon link, iOS is not a target yet), linked from `client/index.html` and served behind the same Access gate as the shell (SATL-67).

## The Evals board (SATL-165)

`views/EvalsBoard.vue` draws `GET /api/evals` with `usePolled` (every 5 minutes, `EVALS_POLL_MS`; the
collector runs hourly) and the same connection and Access words as the other boards.
`api/evals-shape.ts` is its boundary check.

- **One card has figures**, "PR reviewer: cost and convergence", drawn through `ReadingView`
  (`components/evals/PrReviewerFigures.vue`): the last 7 and 30 days side by side, PRs reviewed, single
  clean pass and turn budget exhausted (each percentage beside its count, none under 5 PRs), median and
  90th percentile tokens per PR (attributed rows only), reviewer calls with no PR, PRs by number of
  passes, and from when each window is complete. It says it is not a catch rate (SATL-38).
- **Every other harness is not wired**: plan reviewer (SATL-38), post-deploy verifier, dispatch-agent and
  Eidolon (no ticket yet). Each card says what it would measure and why there is no number;
  `lib/evals.ts` is the one place that reads them.
- The board has no control of its own: nothing runs, compares or asks.

Departures from the design's `Evals.dc.html`: no "Last 30 runs" picker (the two windows are fixed) and no
"Run all now"; no sparklines, deltas or trend chips (trailing totals and percentiles make no trend); no
seeded-bug case table and no model bakeoff (nothing produces either); the reviewer card spans the grid,
because two windows do not fit a third of it; the passes-by-count table is not in the design and uses the
Practices matrix's cell shape; the subtitle's "a score that moves ... means the model moved" is replaced,
since no score exists; "exhausted" is worded as the turn budget it measures.

## The box board (SATL-142)

`views/BoxBoard.vue` over `GET /api/box`, frame `project/Box.dc.html` of the Satlink design; pieces in
`components/box/`. A 24 h / 7 d / 30 d toggle in the header, kept in `?range=` (default 7 d), then: five tiles
(CPU, host memory, GPU memory, hottest sensor, uptime), the charts (CPU, host memory, one per GPU,
temperatures), the containers by memory (six, then all), storage with growth, every sensor, backups, and
not-wired blocks for network, disk I/O and what is using the storage. The tiles are one size and the chart cards
are one size; every other card is as tall as its content.

Each chart is headed "now X | peak Y" (temperatures: the hottest of the three lines), with a dash where there
is nothing current. Pointing at a chart, or the arrow keys, reads that bucket (mean and max, "no sample" or
"no history yet") with its time under the chart. The container table is searched by name, which lists every
match, and ordered by any column but the trend; a row with no limit or no history sorts last both ways.

A chart breaks its line at a bucket with no sample and shades the time before the series' first sample, with
"Collected since ..." under it. Its bottom is 0 and its top is written under it. A chart bucket, a week's
change and a drive's growth are read in `lib/box-page.ts`, each ending in a `never` check. Mock: the cookie
`satlink-box=degraded` draws a failed collector, a missing fan reading and a stale sensor
(`dev/seed-box.ts`).

## The Delivery board (SATL-143)

`views/DeliveryBoard.vue` draws `GET /api/delivery` with `usePolled` (every 30 s) and the same connection and
Access words as the other boards. `api/delivery-shape.ts` is its boundary check and `lib/delivery.ts` the one
place a delivery reading is interpreted (exhaustive over every state and kind). Design: `Delivery.dc.html`.

- Four tiles, "Needs attention" and "Versions, prod and dev". Cards are as tall as their rows.
- State chips sit in front of the version at one width (112 px). A chip is green only for `observed`.
- A last reported deploy is marked amber from 30 days and red from 90 (`deployAgeBand`, both inclusive), in a
  64 px slot in front of the age. Ages are rounded down, so "30 d" and the mark agree.
- A dash is "no value" (an unconfirmed version, or dev and prod not comparable); `0` releases ahead is a
  measurement and its wait reads "none". A service with no succeeded report reads "no report", and with none
  anywhere the deploy tile reads "not known", never 0.
- Anything but a `value` reading draws words: no tile, no table.
- Departures from the design: no "Recent promotes" (SATL-175); no "read N min ago" line (SATL-141: no board
  shows an updated time), only a "stale, as of" mark; "not confirmed" does not name the reported version (it
  is not stored); "Since first seen" can read "at least N"; every service is listed (no "Showing 7 of 18");
  "Waiting" reads "none" beside 0 releases.
- Mock: `GET /__delivery/<value|quiet|stale|unavailable|not_wired>` or a `satlink-delivery` cookie
  (`client/dev/seed-delivery.ts`, invented names).

## The Alerts board (SATL-185)

`views/AlertsBoard.vue` draws `GET /api/alerts` with `usePolled` (every 30 s) and the same connection and Access
words as the other boards. `api/alerts-shape.ts` is its boundary check and `lib/alerts.ts` the one place the
channel, post and signal unions are interpreted (exhaustive, so a new kind is a compile error). Design:
`Routing.dc.html` ("Alerts and routing", the design's Alerts menu entry); `/routing` redirects to `/alerts`. The
Overview's Open alerts tile reads the same evaluator reading and links here.

- A summary strip on top (SATL-215, `SummaryStrip.vue`): OPEN NOW (red only while an outage is open; "Nothing down" in
  green otherwise; "Not known", dashed, when detection is not running), LAST 7 DAYS (incidents, minutes down, one bar
  per local day, "at least" when the server cut the list) and WATCHED ("47 of 48 clear": watched services with no open
  incident, and the last sweep). It says _clear_, not _healthy_: the evaluator only knows failures it judged.
- Four channel cards, then the incident list with the outcome of each message and the warnings in the wide
  column, and the rules in force in the side bar (below them when the window is too narrow for both).
- `RulesCard.vue` lists only when each rule applies; "View details" opens a native modal `<dialog>` with where it
  goes and how it behaves. Each cell carries its own label ("When:", "Goes to:", "Behaviour:"): hidden but read
  aloud under the column headings of a wide window, drawn above the cell when the rows stack (under 760 px). A
  press that starts inside the dialog and is released on the backdrop does not close it. The dialog lives in the
  board's data branch, so a body that fails the shape check (the "No alerts to show" card) destroys it; that is
  left as is. Departure from the design, by the owner's ruling (SATL-201): the design gives the
  rules the wide column, but they are checked now and then while incidents and warnings are watched.
- Chips of a kind are one width (`ToneChip`'s `column`), so the text beside them lines up. An unresolved incident
  reads "Down" and a resolved one "Recovered", each with ▼/▲ (SATL-215, the AlertsLive frame; this replaces
  SATL-201's "Triggered"); the API's state is still `open`. "Posted"
  is light blue (`--chip-info-*`), not green: a sent message says nothing about health.
- States: configured, not configured (Catenary card says so, incidents still listed, nothing claimed sent), empty
  (no incident, with the evaluator's measured 0), detection stopped (no count; the list is warned as possibly out of
  date) and failed (the shared "No alerts to show" card).
- A `signal` the build does not know reads `a signal this build does not know ("...")`, bounded to 32 characters.
- **Incident cards** (SATL-215, `IncidentsCard.vue`): an open incident is a red-tinted card with a DOWN pill, the
  service large, `since HH:MM · N min`, and a dashed "Recovery: waiting for N healthy checks in a row" step; a resolved
  one shows RECOVERED, `HH:MM → HH:MM · down N min` and a time bar with the down span marked. Down and Recovered are
  steps with ▼/▲ markers. Under each step is the exact stored text, plain (neither Catenary client renders markdown, so
  none is interpreted here), and a chip: `✓ Posted HH:MM` (a link to the Catenary thread when the response carries a `threadUrl`, SATL-221; it opens the thread and not the message, because Catenary has no message permalink, so its accessible name says "opens the Catenary thread"; same tab, with a visible focus ring; plain text without one), `✕ Not posted · retrying`, `✕ Never posted` or "Waiting to post". Resolved incidents
  older than 24 hours fold behind "Show N older incidents", except the newest one and any with an undelivered post. A card
  has `id="incident-<uuid>"`, and `/alerts#incident-<uuid>` scrolls to it (opening the fold if needed): that is the link a
  post can carry. Times are the browser's local time.
- Departures from the design: no "Send a test page" or "Quiet hours" button (no non-GET route exists); Direct push,
  Off-box heartbeat and Switchyard filing are drawn not wired, and the Switchyard panel is left out; only the rules in
  force are listed; the Catenary thread panel is Satlink's own incident list in Satlink's theme (not a copy of the
  conversation, no Acknowledge or Open incident buttons, no "Open in Catenary" button; the only link is the Posted chip's); the channel is the bot's direct
  message, not `#ops`; the page heading is the menu entry's board title.
- **Warnings group** (SATL-201, `components/alerts/WarningsCard.vue`, under the incidents card): a service that is up
  with an optional feature reporting a problem (SATL-193) is listed apart from the outages and is not in the
  detection count. Each listed feature (`warnings.watched`) shows its last reading, or "Never reported" (nothing is
  stored, which is not "fine"). An open warning shows its problems (setting names and four fixed words), its
  `asOf`, and the `detected` message; a reading older than 5 minutes is "Not confirmed" in words with its time, and
  no stored reading at all says "No reading" and shows only what the `detected` event recorded. A resolved warning
  says how it ended from `ending`: "Cleared" (fixed) or "Closed ... nothing confirmed a fix" (the watch was
  removed); the client never reads the message to tell them apart. Its chip follows the same field
  (`endingMark`): a fix is the green "Resolved", a retired watch the neutral "Closed", never green. Interpreted in `lib/alerts.ts`
  (`warningMark`, `watchedMark`, `endingText`, `endingMark`), exhaustive over the reading kinds (invariant 16).
- Departures from the design for the warnings group: the design has a WARN severity chip and a WARN rule row
  (used) but no warnings section, no "never reported" row and no stale or no-reading state; those are new and
  follow the page's own cards and chips. The WARN rule is the second rule of the rules card.
- Mock: `GET /__alerts/<configured|not_configured|empty|detection_stopped|unknown_signal|warning|warning_stale|warning_no_reading>` or a `satlink-alerts` cookie
  (`client/dev/seed-alerts.ts`, invented names).

## Run it against the mock (synthetic data)

```sh
bun run --cwd client mock                                 # synthetic seed on 127.0.0.1:4590
SATLINK_API_URL=http://127.0.0.1:4590 bun run --cwd client dev
```

`client/dev/seed.ts` is invented (`svc-alpha`, `repo-alpha`, ...); `GET /__scenario/<name>` on the mock (`partial`, `short_history`, `no_baseline`, `stale`, `future`, `unavailable`, `not_wired`, `undecided`) switches the practices answer and the Overview's coverage panel: screenshots for PRs come from it and from nothing
else, because Trestle is public and permanent. `client/dev/` is not part of the production bundle.
The PR reviewer's states (`value`, `few`, `empty`, `stale`, `unavailable`, `not_wired`) are switched by
`GET /__evals/<name>`, or per browser by the `satlink-evals` cookie.

## Against a real server

A real server refuses any request without a Cloudflare Access assertion (`403`), which only the edge
mints, so the dev server is run against the mock above. The board shows the "Access required" state
(`components/AccessDenied.vue`) on a `403` or `401`: nothing is typed there, the browser holds no
credential of its own, and "Sign in again" reloads the page through the Access login.

## `VITE_API_BASE`

Default `/api` (same origin; in dev the Vite proxy forwards it). An absolute base must be `https://` or
loopback (`localhost`, `127.0.0.1`, `[::1]`): any other `http://` base is refused with a visible "API
address is not allowed" state and nothing is sent.

# UI: the Service board (SATL-47)

`/services/:name` draws `GET /api/services/{name}?env=` (`docs/api.md`, types in `shared/src/services.ts`).
It reuses the Overview's pieces (`apiGet`, `usePolled`, `ReadingView`, `StatusChip`, `KpiTile`, `Card`,
`EnvToggle`, `lib/format.ts`) and adds `api/service-shape.ts` (the boundary check), `lib/service.ts`
(availability words, hourly series, deploy-marker placement, all `never`-checked), `lib/chart.ts` (the
polyline geometry `TrendLine` now shares) and `components/service/`. `composables/useBoardFeedback.ts` holds
what both boards say about a failing read.

- **Reaching it.** Each name in the Overview's services table is a link. The nav "Services" item opens the
  list (below), and the breadcrumb leads back through it. The name is a router param: it is checked against the shape of a
  service name before anything is sent (a name that fails is "unknown" with no request), encoded into the
  path by `getService`, and only ever drawn as text. A 404 is the "unknown service" state with a link back;
  the server's body is never read or shown (a name that fails the check says "not a valid service name").
  The env is the `?env=` query parameter (junk falls back to prod), so a reload keeps Dev or Both, which
  behave as on the Overview.
- **One heading (SATL-140).** The route sets `meta.ownHeading`, so the shell draws no title for it and
  `components/service/ServiceHead.vue` draws the page's only `h1`: breadcrumb, a state dot, the name, the
  status chip, "prod <version> <sha>", a "dev <version>" chip only while the comparison is a value, and the
  Prod / Dev / Both toggle at the right. Before the server has named the service, and on a 403, the heading
  reads "Service". The dot takes a state's colour only for a current observation: stale, unprobed and
  unavailable are a hollow dotted ring (`statusDotTone`). Under the name sit **uptime** ("since the container
  started") and **restarts** ("since the container was last recreated"). Under Dev the head keeps the name
  and draws no reading.
- **Layout (SATL-140), as the design draws it.** One row of four KPI tiles (two by two at 900 px and below);
  then two columns: the plot over People, and beside them (380 px) Prod vs dev, Delivery and Practices for
  this repo. Each column stacks on its own, so no card waits for its neighbour; the design draws two aligned
  rows, which left a gap under the shorter card. Under 960 px of content width there is one column, in the
  design's order: plot, Prod vs dev, People, Delivery, Practices (CSS `order`; the document order is by
  column). Without a comparison the side column starts with Delivery. Cards are as tall as their content.
- **KPI tiles.** Availability 30 d, with 24 h and 7 d as lines under it; p95; requests per minute, with the
  24 h 5xx rate under it; Online (the people count below, or what the reading says instead).
- **Availability (30 d, 24 h, 7 d).** A percent only for a `percent` result, truncated rather than
  rounded up (99.996 reads 99.99), with how much of the window was observed. `insufficient_coverage` shows
  "N% of the window observed" and no percent; `insufficient_history` shows "N days of history"; `unprobed`
  is the grey chip. Coverage is rounded down too.
- **Other figures.** p95 (in ms, s or min) and request rate (Traefik-routed only, the API's coverage text in
  the tooltip). The error rate is the 5xx share of requests; without requests there is no rate, never 0%.
- **The chart's range (SATL-217).** The Traffic card header carries a `1 h | 3 h | 24 h | 3 d` control beside the
  title ("Requests and errors, last 24 h"), the box's `RangeToggle` made options-driven (equal-width
  segments, 36 px). The choice is `?range=` in the URL (default 24 h; a reload keeps it) and is not part of
  the polled key: a change reads again at once and keeps the data, the poll clock, the counts and any notice.
  Only the plot follows the range (and the deploy band); the tiles and the WebSocket block do not. The plot is
  drawn only for a response whose `chartWindow.range` is the chosen one (`answersRange`): while another range
  answers, or the read for it fails, the plot area says "Loading the last 3 d…" or "The last 3 d has not
  loaded." and the control, its focus and the tiles stay. Buckets are drawn by state: pending is blank, a gap is
  shaded, a measured zero is on the baseline, an incomplete bucket (minutes missing) is hatched and a bucket
  still filling says "so far". Ticks are local 10 min, 30 min, 6 h and 12 h steps (1 h, 3 h, 24 h, 3 d), with the
  date at midnight on 3 d. The design (`Service.dc.html`) draws no control; `Box.dc.html`'s header segmented
  control is the model, at the built 36 px.
- **The 24 h plot (SATL-64).** One plot, "Requests and errors", 180 px tall, in plain SVG: requests per minute
  as a line over a light area, 5xx as a red line, light gridlines, a deploy band, x ticks every six hours
  ending in "now", in 12-hour am/pm form ("2a", "8a", "2p", "8p"; midnight is "12a", noon "12p"; `formatTick` in `lib/format.ts`; the tooltips and the text table read "2:03 pm" via `formatTime12`). This is a deliberate departure from the design's "15:00"-style ticks (SATL-65): the owner reads am/pm, and two characters still fit at 360 px where "02:00" collided (SATL-64). Local time handling is unchanged; other boards keep 24-hour `formatTime`. Requests are per minute and 5xx are per hour, so they do not share a scale: requests read on
  the left axis, 5xx on the right axis in the error colour, each titled with its unit and its own peak. An hour
  with no requests sample is a shaded gap (both lines break; the band has a dashed edge as well as a fill). An
  hour whose requests were measured and were all zero is a measured zero on the baseline: 5xx is a subset of
  requests, so it is provably 0 too (`bucketTraffic` in `lib/service.ts`; the collector's rows are unchanged).
  Requests above zero with no 5xx row prove nothing, so the 5xx line breaks there and nothing is hatched. A
  scale is never set by one outlier (`axisScale`: a value over ten times the next-largest is clipped, drawn
  with a chevron and still named in the peak label); axis labels read "1.2k", latencies read ms, s or min
  (`scaleLatency`). p95 is the KPI tile only. The legend is five short chips in one wrapping row (requests / min, 5xx / hour, shaded (no data), flat (no requests), deploy), the peaks sit under the axis titles so the plot comes first on a phone, and the full wording (own scales, the gap, measured zero, the deploy claim) is in a "How to read this" `<details>` under the plot at every width. There is no narrow-screen breakpoint: the target is 412 to 448 px with 360 px as the floor. The chart has a sentence (peaks, latest, hours with no data, hours
  with no requests) and a visually hidden hourly table; the hidden style is on a wrapper `div`, not the
  `table`, because a table's caption escaped the clip in Firefox. A deploy mark is for the whole service, so in
  Both it appears on both environments' charts. Deploy marks are the reporter's claim: "reported deploy (the
  reporter's claim, not observed)", never "deployed". WebSocket upgrades are a separate block with their
  covered minutes (a lower bound when the collector missed some).
- **Prod vs dev, Delivery, Online, People.** The comparison card is drawn only when the API says both sides are
  observed; otherwise it is left out (SATL-115). The last reported deploy is one claim for the
  whole service, not split by environment. Its absence while dev is hidden is SATL-136. Delivery shows the
  ledger's state word per environment, the drift and the reported deploys. The Online tile (SATL-32,
  SATL-147) is one count captioned with what it measures: "watching now" on `argosy`, "active in the last
  15 minutes" on `lyceum`. A zero is drawn as 0; unavailable and `not_wired` draw no number; any other
  service reads `not_in_source` and draws no number. The "People on <service>" card repeats no count: it
  says the per-person list is coming later (SATL-148; errors by person SATL-149) and draws no table. No
  names.
- **Practices for this repo (SATL-140).** `components/service/ServicePracticesCard.vue` reads
  `GET /api/practices` on its own (every 5 minutes), so its failure costs only the card. The repo is the one
  row whose `composeServices` includes the service's name (`rowForService`): the repo list's record of which
  compose service runs the repo's image. Names are never compared. None, or more than one, reads "No confident
  match" and draws no cell. Cells use the Practices board's marks and words (`cellState`), with the scan's
  evidence under a missing, stale or unreadable one; unreadable and undefined are never gaps. `n / of` is
  shown only when every applicable cell was read, otherwise the board's sentence ("5 of 7 present, 1 not
  known"). No scan, not wired, a 403 and a latest run that failed draw words and no cell (a failed run hides
  the earlier scan, as the Overview's coverage panel does); a stale or future-dated scan keeps its cells under
  a warning; a failed refresh keeps the last good cells, flagged as "Connection loss" says.
- **Cut from the design** (the API has no data for them): the description, language and Access line under the
  name, the p50 and outage notes and the 24 h distinct-people note on the tiles,
  the whole people table (user, last seen, errors, via; coming later, SATL-148) with its search, the `arin`
  callout (SATL-149), its current route column (not wanted), migrations, the Bindery key and Access AUD
  rows, the Overview/Users/Delivery/Config/Logs tabs, the "Ledger" link and the "Self-report" card. Prod /
  Dev / Compare became Prod / Dev / Both.
- **Mock.** `bun run --cwd client mock` also serves `/api/services/svc-alpha` (healthy, one gap hour, one
  reported deploy), `svc-bravo` (degraded, `insufficient_coverage`), `svc-charlie` (unprobed), `svc-echo`
  (everything unavailable) from `client/dev/seed-service.ts`; any other name is a 404. The practices card matches
  `svc-alpha`, `svc-bravo` and `argosy` to synthetic repos; the other synthetic services match none.

# The Services page (SATL-145)

`/services` (`views/ServicesBoard.vue`) is the launching point to a service: every row of `GET /api/overview`
(prod) in the Overview's `ServicesTable` with its detailed columns ("The services table"), titled "All services",
under a search by name. Enter opens an exact name or the only match. It has the Overview's loading, failure, stale
and 403 states, and no figures of its own. The design draws no list board; this follows the owner's ruling that it is
a bigger version of the Overview's card.

- The Overview's card shows the first ten rows, with "Showing X of N · sorted by attention" and "View all N" to
  `/services`, as the design draws it. The order is the server's.

## The services table (SATL-138)

`components/ServicesTable.vue`, drawn by the Overview and the Services page. Design: `Main.dc.html`, the services card.

- Four columns: Service, Prod version ("Version" for `env=both`), p95 and 24 h, one 44 px row for a service
  with nothing to report. The design's Users column is cut (above).
- **Status** is `ServiceStatus.vue`, in the Service column: a mark with a glyph of its own per state (✓ healthy,
  ✕ unhealthy, ! unreachable, ? unprobed, an empty dashed ring for no reading; `lib/status-mark.ts`, exhaustive) in
  place of the design's colour-only dot. Words print under the name for every state but a fresh healthy one, which
  keeps them for screen readers only: the state and cause, the unprobed and unavailable sentences, "stale, as of".
- **Not in the Overview's card:** requests per minute, restarts, uptime and the commit sha (the Service board shows
  all four; the sha is also the version's tooltip). None of them orders the rows.
- **The Services page is the detailed table** (the `detailed` prop; the design draws no list board). On a card of
  980 px or more it adds Requests, Restarts and Uptime columns and the short sha beside the version, one line per
  ordinary service. Windows and coverage are in the headers and under the table, never per cell. A narrower card
  draws the Overview's set.
- A version, p95, requests, restarts or uptime with no value draws its label ("Unavailable", "Not wired") with the
  reason in the same `InfoTip` an Unprobed chip uses (hover, focus, tap; the label is the button's name), on the
  Overview's card and on the Services page alike, so a gap never makes a row taller and no sentence is printed in a
  cell. A "stale, as of" mark stays printed beside the value. The cards (`ReadingView` without `compact`) print the
  reason, where they have room.
- The dev chip reads "dev <version>" and is drawn only when dev is ahead. A ledger gap or a stale "in sync" is
  drawn with the word "dev" beside it.
- The 24 h bars differ in height as well as colour: a healthy hour is full, unreachable shorter, unhealthy
  shortest. An unprobed hour is a solid muted block and a gap (no data) a hollow cell with a solid
  `--text-faint` outline (SATL-146; the design draws only ok and warn cells, so both are departures). Neither is ever green.
- The legend for the bars and the dev chip sits behind an "i" beside the card's title (`components/InfoTip.vue`,
  SATL-151; a departure from the design, which prints it in the header, on the owner's instruction). A hovering
  mouse, keyboard focus or a tap shows it; Escape, a second activation, leaving it or a press elsewhere hides it.
  It is the button's `aria-describedby`, so a screen reader hears it without opening it. It is placed against the
  card's header, so it takes its width from the card, and goes above the button when there is no room below.
- The p95 and request windows ("worst of the last 60 min", "mean of the last 60 min") are said once under the
  table, from the readings, and per value in a tooltip.
- The layout follows the card's width (a container query, not the window's): under 560 px each service is a block
  (name and status, version and p95, bars) and the column headers are visually hidden. Nothing scrolls sideways.

# Connection loss (SATL-157)

The boards and the Service board's practices card share these rules (`composables/usePolled.ts`,
`lib/connection.ts`). No design draws these states: the owner waived the design for them.

- **A range change** (Service board) reads again at once, aborting a read in flight, and is no failure: the
  data, its time, the failure count and a shown notice stay as they were, and a state is lowered only by a
  successful read. The plot waits for its own range's answer; nothing else does.
- **Reads.** A success waits the poll interval (30 s; Practices and the card 5 min). A failed read is
  retried after 2 s, 5 s, 10 s and then every 30 s until one succeeds, on every reader. A hidden tab
  holds no timer.
- **At once.** The tab returning to view and the window's `online` event read immediately. A read in
  flight is aborted and replaced, keeping the data and counting as no failure, at most once until a
  read settles. `offline` and `navigator.onLine` flag nothing.
- **Threshold.** Nothing is flagged before 4 consecutive failures (`network`, `server`, `invalid` and
  `not_found` together). Until then the page looks as after the last success, or stays on "Loading".
  A success or a key change resets the count.
- **Old data.** A failed read, a first `signin` included, that finds the last good data older than the
  poll interval plus 5 minutes (5.5 min; 10 min on Practices) flags at once.
- **Shown at once, not counted:** a 401 or 403 ("Access required"), a refused API base, a render that
  threw, and the Service board's unknown service (which ranks below "Access required").
- **What shows**, from weakest: nothing, flagged, signed out, refused. A later failure never lowers it;
  only a success or a key change clears it. A refusal drops the data.
- **Flagged.** The amber note at the top of the board, pinned while scrolling, names the latest counted
  failure and the time of the data (with the date when not today), with "Reload page". Before any
  counted failure (old data, first `signin`) it says "The latest read did not succeed". With no data,
  the "Nothing is shown rather than a guess" card has the button. Data is never dimmed. The card keeps
  its own note, not pinned. "Updates have resumed" follows a success that clears flagged or signed out.
- **Signed out.** The API never redirects, so a redirected read (`redirect: "manual"`) is the Access
  login. The first is retried after 2 s; a second in a row shows "Your sign-in appears to have ended"
  and "Reload page" (it "appears": a captive portal looks the same), over the kept data or alone, under
  Dev too. A `signin` neither adds to the failure count nor resets it. Reads continue at the poll
  interval.
- **The one automatic reload** (`lib/signin-reload.ts`): when the lapse is first confirmed, the page
  reloads. A path that caused a reload cannot cause another until it has succeeded, and a tab reloads at
  most once in 10 minutes; the record is in `sessionStorage`, and without a usable one nothing reloads.
- **A board that will not load** (`chunk-recovery.ts`): when a lazy chunk or its stylesheet fails,
  `GET /api/version` is asked before the page is loaded afresh. No answer or a 5xx holds the navigation
  and asks again on the same delays and on `online`; any other answer loads the page. Every later
  navigation in that document takes the same path. After 4 failed asks a note at the bottom of the shell
  says so, with "Reload page". Choosing another page replaces the held one. A path gets one such load
  until it renders (`window.name`).
  When that one load is spent and the path's files fail again (SATL-159), the shell's bottom note says "The page
  you chose could not be loaded" with "Reload page", which loads that path afresh. Nothing reloads by itself, so
  it cannot loop; choosing another page, or the one shown, clears it. The board area stays empty (no board, no figure).
- Each rise to flagged or signed out writes one `console.warn`: path, error class, status,
  `response.type`, count and `navigator.onLine`.
- **Mock:** the cookie `satlink-mock=down` (503) or `signin` (cross-origin 302) breaks `/api` for that
  browser context only.

# App shell layout (SATL-60)

- The sidebar is 200 px expanded and 64 px collapsed (SATL-114). Its foot is the version line over one row: the
  theme switcher at its natural width on the left, the collapse control on the right. On the collapsed rail that
  row becomes a column: the three theme icons stacked, the arrow below them.
- The collapse control is an arrow: left when expanded, right when collapsed, named "Collapse navigation" /
  "Expand navigation" with a matching `aria-expanded`.
- The system / light / dark switcher is icons only (monitor, sun, moon), each with an accessible name and a 36 px
  target. Persistence (`theme.ts`) is unchanged.
- The menu is the design's: Overview, Services, The box, Practices, Evals, Delivery, Alerts, Ask (SATL-141,
  `nav.ts`). Alerts carries no badge: there is no figure to show. A page not built yet says it is coming later
  and names its ticket. Incident and Routing have no menu entry and are linked from the Ask and Alerts pages.
- No board shows an "updated" time or a Refresh button (SATL-141): boards poll, and a flagged refresh gives
  the time of the last good data.
- Scope (Prod / Dev / Both) and the Overview's actions are drawn by the board through `HeaderControls.vue`, which
  teleports them into the app header (`header-slot.ts`) where the theme switcher used to be. The theme switcher
  carried no reading, so nothing the header showed was lost. Without a shell a board draws them in place.
- The Practices filter pills are a board control, not a scope: they stay in the board.

# Storage tile (SATL-62)

The Overview's box card draws one `StorageTile` instead of a tile per mount (`components/StorageTile.vue`, pure
rules in `lib/storage.ts`, thresholds and `storageTone` in `shared/src/host.ts`).

- **Collapsed:** free and capacity over the readable drives, one stacked bar (a segment per counted drive,
  sized by capacity, filled by used), and the drive highest on the scale ("Highest on the scale: /x, 5.0% free
  (Critical)"). Free percent is floored to one decimal.
- **Colour:** a drive with 15% or less free is yellow (`STORAGE_YELLOW_FREE_FRACTION`), 7% or less red
  (`STORAGE_RED_FREE_FRACTION`), both inclusive. The card takes the worst counted drive's tone (an edge and the
  word "Low" / "Critical": never colour alone). The highest drive is red over yellow over ok, then the least free.
- **Expanded:** a button with `aria-expanded` and `aria-controls` opens the per-drive list: path, used, total,
  free, percent, the same tone, the forecast. An `unavailable`, `not_wired` or `unprobed` drive is drawn by
  `ReadingView` as itself, with no bar and no number.
- **Totals are over readable drives only**, and "N of M drives readable" is said whenever any configured path is
  not. With none readable there is no total and no colour. A `value` whose numbers contradict itself is not read.
- **One filesystem, counted once:** by `deviceId` (`st_dev`, `docs/api.md`). The first path in configured order is
  counted, the others say "Same filesystem as ...". A drive with no device id is never merged; when more than
  one counted drive has none, the tile says a shared filesystem among them would be counted twice.
- **Mock:** `GET /__storage/<default|levels|many>` on the mock (`client/dev/seed.ts`, invented names): `many` is a
  dozen paths with one yellow, one red, one unavailable, one not wired and one duplicate.

The box card's "Container memory" item (SATL-45) lists the largest containers (eight, then "and N more"):
name, used over limit with a meter, or "(no limit)" and no meter when the container has none. Every reading
kind goes through `ReadingView`, so an unreadable source is the usual `unavailable` text, never 0 B.

# Version footer (SATL-87)

The sidebar's foot draws one quiet line, "Version <x>", read on load from `GET /api/version`
(`getVersion` in `api/client.ts`, drawn by `SideNav.vue`), and again on `online` or a return to the tab
while it is unknown. `dev` is drawn as reported. A failed or malformed
read, and the moment before it answers, draw "Version unknown", never a guess. It is hidden on the collapsed
rail (the `lbl` class). The mock serves a synthetic `1.4.2`.

# LLM usage card (SATL-102)

A full-width card on the Overview between the Services / The box row and the lower row (`LlmUsageCard.vue`),
drawn from `panels.llmUsage` (`docs/api.md`, `docs/collectors/llm-usage.md`) and the design's `LlmUsage*`
frames (Claude Design artifact `NftrwLWgGHi4vtGDiapqZj`, version 1796597257-8ba1). It links nowhere and there
is no Service card or drill-down for it (the figure is an estate total, not Switchyard's health).

- **One place decides** (`lib/llm-usage.ts`): every reading kind (`cardView`, `figure`, ending in a `never`
  check) and every reason class (`REASON_VIEW`, a `Record` over `UnavailableReason`), so a new kind or class
  is a compile error. The component only draws.
- **States:** a measured day (five figures and the 7 day share-of-tokens strip); a lower bound (an unpriced
  model: "at least" on both spend figures, the "excludes unpriced models" chip, an "unpriced" tag; the tooltip
  is hedged because "unpriced" is inferred); stale (the collector missed runs: figures kept, amber border,
  window chip "to HH:00" from the producer sweep hour, "hasn't completed a run since" the collector's last run);
  unavailable (earlier figures hidden; one sentence each for `switchyard_unreachable`, `producer_stale`,
  `token_not_instance_wide`; any other class is the generic chip with no cause sentence); not wired (the
  collector is not registered or has never run: "This is not zero usage."); zero calls (0, $0.00 and 0 are
  numbers, the p95 reads "no calls", never 0). The error rate is always the dashed "Not wired: needs SWY-535"
  chip.
- **Times are UTC** (the windows are UTC days): `formatUtc`, `formatUtcClock`.
- **Width, not viewport:** the card sizes itself by container query. Below 720 px figures go two by two with
  the error rate as one row; below 460 px the legend names the top model and counts the rest, the strip still
  draws all of them. The phone (390) and the Fold's inner screen (1088 x 821) are web viewports, not native
  clients; the Fold has no two-pane Glance here, so the card follows the board's single column.
- **Mock:** `GET /__llm/<value|lower_bound|stale|unreachable|producer_stale|token_not_instance_wide|`
  `generic_unavailable|not_wired|not_run|zero_calls|fold>` on the mock (`client/dev/seed.ts`, invented names),
  or a `satlink-llm=<name>` cookie for one browser context (the e2e tests use it).
