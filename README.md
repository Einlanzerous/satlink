# satlink

Estate health dashboard for the Construct estate. Bun + Hono + Drizzle backend with scheduled collectors, Vue 3 + Vite frontend.

Tracked in Switchyard under SATL.

## Configuration

`PORT` (default `4015`) and `HOST` (default `0.0.0.0`) set where the server listens. The default binds every interface, which a container needs; set `HOST=127.0.0.1` (or `::1`) for a local or dev run that must stay on loopback. `HOST` takes an IPv4 or IPv6 address (an IPv6 one may be bracketed) or a bare hostname; blank is the default and anything else fails boot. Every variable is parsed in `server/src/env.ts`.
