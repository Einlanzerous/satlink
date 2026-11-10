# UI: the Overview board (SATL-29)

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

## Run it against the mock (synthetic data)

```sh
bun run --cwd client mock                                 # synthetic seed on 127.0.0.1:4590
SATLINK_API_URL=http://127.0.0.1:4590 bun run --cwd client dev
```

`client/dev/seed.ts` is invented (`svc-alpha`, ...): screenshots for PRs come from it and from nothing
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

# UI: the Service board (SATL-47)

`/services/:name` draws `GET /api/services/{name}?env=` (`docs/api.md`, types in `shared/src/services.ts`).
It reuses the Overview's pieces (`apiGet`, `usePolled`, `ReadingView`, `StatusChip`, `KpiTile`, `Card`,
`EnvToggle`, `lib/format.ts`) and adds `api/service-shape.ts` (the boundary check), `lib/service.ts`
(availability words, hourly series, deploy-marker placement, all `never`-checked), `lib/chart.ts` (the
polyline geometry `TrendLine` now shares) and `components/service/`. `composables/useBoardFeedback.ts` holds
what both boards say about a failing read.

- **Reaching it.** Each name in the Overview's services table is a link. The nav "Services" item is
  unchanged (there is no list page). The name is a router param: it is checked against the shape of a
  service name before anything is sent (a name that fails is "unknown" with no request), encoded into the
  path by `getService`, and only ever drawn as text. A 404 is the "unknown service" state with a link back;
  the server's body is never read or shown.
- **Availability tiles (24 h, 7 d, 30 d).** A percent only for a `percent` result, truncated rather than
  rounded up (99.996 reads 99.99), with how much of the window was observed. `insufficient_coverage` shows
  "N% of the window observed" and no percent; `insufficient_history` shows "N days of history"; `unprobed`
  is the grey chip. Coverage is rounded down too.
- **Other tiles.** p95 and request rate (Traefik-routed only, the API's coverage text in the tooltip), error
  rate (5xx share of requests; `unavailable` without requests, never 0%), restarts ("since the container
  was last recreated") and uptime.
- **The 24 h charts.** Requests per minute and worst p95 as lines, 5xx per hour as bars, in plain SVG. An
  hour with no sample is a shaded gap (the line breaks, there is no bar); a measured 0 is a point on the
  baseline or a hairline bar, so the two never look alike. Deploy marks are the reporter's claim:
  "reported deploy (the reporter's claim, not observed)", never "deployed". WebSocket upgrades are a
  separate block with their covered minutes (a lower bound when the collector missed some).
- **Prod vs dev, Delivery, People.** The comparison is drawn only when the API says both sides are
  observed; otherwise `not_comparable` is shown as itself. The last reported deploy is one claim for the
  whole service, not split by environment. Delivery shows the ledger's state word per environment, the
  drift and the reported deploys. People is a `not_wired` card naming SATL-32.
- **Cut from the design** (the API has no data for them): route, errors and via columns, the `arin`
  callout, migrations, the Bindery key and Access AUD rows, the Users/Delivery/Config/Logs tabs, the
  Practices-for-this-repo and "Self-report" cards. Prod / Dev / Compare became Prod / Dev / Both (the
  comparison always shows).
- **Mock.** `bun run --cwd client mock` also serves `/api/services/svc-alpha` (healthy, one gap hour, one
  reported deploy), `svc-bravo` (degraded, `insufficient_coverage`), `svc-charlie` (unprobed), `svc-echo`
  (everything unavailable) from `client/dev/seed-service.ts`; any other name is a 404.
