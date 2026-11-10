# UI: the Overview board (SATL-29) and the Practices board (SATL-36)

The client (`client/`, Vue 3 + Vite) draws `GET /api/overview` (`docs/api.md`, types in
`shared/src/overview.ts`). The board invents nothing: every number is a `value` reading, and every
other kind (`unprobed`, `not_wired`, `unavailable`) is drawn as itself.

## Pieces to reuse (the Service board, SATL-47, imports these)

- `src/api/client.ts`: `apiGet(path, parse, query)` returns `{ ok, data } | { ok: false, error }` where
  `error` is `unauthorized` (401), `server` (5xx), `network` or `invalid` (any other status, bad JSON,
  or a body `parse` refuses). `getOverview(env)` is one use of it. Base URL: `VITE_API_BASE`, default `/api`.
- `src/composables/usePolled.ts`: polling (30 s), pause while the tab is hidden, last good data kept
  when a refresh fails; a key change drops the old data and aborts the old request, and an answer for
  a superseded key (or after unmount) is dropped.
- `src/api/overview-shape.ts`: the structural check on what the board reads; a body that fails it is
  the "unreadable" state, never a half-drawn board.
- `src/components/ReadingView.vue` with `src/lib/reading.ts`: one reading of any kind. The `value`
  slot draws a measurement; `describeReading` ends in a `never` check, so a new kind in the shared
  types does not compile until it is handled. `StatusChip`, `DayCells`, `MeterBar`, `TrendLine`,
  `Card`, `KpiTile` and `lib/format.ts` are the small parts.

## What the board does

- Prod / Dev / Both calls the API with `env`; changing it drops the old data, it never shows prod
  under a dev label.
- The banner's tone is `Banner.severity`, never derived from counts. Stale data keeps its value and
  gets a "stale, as of" mark.
- A failed refresh keeps the last good data, muted and flagged "may be out of date". With no data
  yet, a failure shows words and no board.
- p95 and request rate carry a "Traefik-routed only" label per cell and the API's full `coverage`
  text under the table.
- Cut on purpose: the Users column, the time-range picker, "Ask Relay", the incident link, the alerts
  list, the GPU 24 h chart. Practices and Evals are `not_wired` tiles, not boards.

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
  ("7 of 8 present, 1 not known", "Nothing could be read for this repo"), never a smaller denominator.
- A `not_defined`/`not_implemented` column is drawn as that for every row (header note names `decidedBy`, SATL-33).
- KPIs: no trend number without a trend: `short_history` reads "N of 30 days of history", `no_baseline_in_window` reads
  "history has a hole where the 30-day baseline should be". Biggest gap names its column's unreadable cells.
- The gap panel lists every defined cell that is not present, with the scan's evidence and the registry's fix and a
  copyable path (fix only for missing or stale; an unreadable cell is "not known").
- `unavailable` is said by reason (no scan yet, scanner unavailable, scanner error); `not_wired` names its ticket;
  `scan.stale` and `scan.datedInFuture` are a banner above the KPIs.
- Cut on purpose: the design "Draft a ticket for these" button. The grid scrolls inside its own container with the
  repo column pinned.

## Run it against the mock (synthetic data)

```sh
bun run --cwd client mock                                 # synthetic seed on 127.0.0.1:4590
SATLINK_API_URL=http://127.0.0.1:4590 bun run --cwd client dev
```

`client/dev/seed.ts` is invented (`svc-alpha`, `repo-alpha`, ...); `GET /__scenario/<name>` on the mock (`partial`, `short_history`, `no_baseline`, `stale`, `future`, `unavailable`, `not_wired`) switches the practices answer: screenshots for PRs come from it and from nothing
else, because Trestle is public and permanent. `client/dev/` is not part of the production bundle.

## Run it against a real server

```sh
SATLINK_API_URL=http://localhost:4015 SATLINK_DEV_API_TOKEN=<API_TOKEN> bun run --cwd client dev
```

The Vite dev proxy forwards `/api` and adds `Authorization: Bearer` from `SATLINK_DEV_API_TOKEN`. That
variable is read by the dev server process only (no `VITE_` prefix), so it is not in client code or
the bundle. Without it, the board shows the Connect form.

## `VITE_API_BASE`

Default `/api` (same origin; in dev the Vite proxy forwards it). An absolute base must be `https://` or
loopback (`localhost`, `127.0.0.1`, `[::1]`): the bearer token goes there, so any other `http://` base is
refused with a visible "API address is not allowed" state and nothing is sent.

## Interim auth (SATL-16 is undecided)

`/api` is a fail-closed bearer gate. Until the real access design (Cloudflare Access) lands, a
"Connect" form asks for the API token and keeps it in `sessionStorage`: this tab only, never
`localStorage`, never in a URL, never logged, and cleared the moment the server answers 401. It is a
stand-in: delete `src/api/token.ts` and `ConnectForm.vue` when SATL-16 is decided. Anyone who can run
script in the page can read it, which is why it must not outlive the tab.
