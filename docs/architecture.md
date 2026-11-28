# auto:Invent architecture

## Why it's a local app

The AWS Events API signs attendees in with AWS Builder ID, using OAuth 2.0 authorization code + PKCE. The redirect must be a loopback address on ports 8484–8489, and there's no hosted redirect. The API also doesn't answer CORS preflight requests, so a browser can't send an `Authorization` header to it directly.

So auto:Invent runs on the attendee's machine. A small Node process signs them in, holds their tokens, and calls the API. The browser UI talks only to that process.

```
 Browser UI (React)  ──/api──▶  Local app (Node, 127.0.0.1:8485)  ──Bearer──▶  api.awsevents.com (REST + /mcp)
   planner runs here             sign-in, cache, sync, seat watcher             oauth.awsevents.com (Builder ID)
                                 optional: Amazon Bedrock (your account)
```

## Layers

| Layer | Where | What |
|---|---|---|
| 1. Local web app | Your laptop | The whole product |
| 2. Cloud deploy (in progress) | *Your own* AWS account, as a CloudFormation stack | Phone access over HTTPS, an always-on seat watcher, a morning briefing, and a private calendar feed |
| 3. Public demo | Static S3 + CloudFront | The full UI on dummy data. No backend, no sign-in. |

## Planning

`packages/core` is isomorphic TypeScript, so the same planner runs in the browser, in the local app's MCP server, and in Lambda.

1. **Normalize the catalog.**
   - Turn local wall-clock session times into instants.
   - Map venue names onto the official campus.
   - Group repeats by base session code.
   - Attach format info (recorded or not, hands-on, queue buffers).
2. **Score each session** against the profile.
   - Deepen vs explore, level fit, hands-on preference and in-person value.
   - Optionally blend in a Claude rerank of the top sessions.
   - Assign must / want / nice tiers.
3. **Place anchors.** Reservations and commitments are fixed. Must-sees are placed next, trying their repeats if they clash; true clashes are reported, never silently dropped.
4. **Solve each day** with a dynamic program over time-ordered items.
   - A transition is allowed only if you can get from A to B in time. That includes the chosen travel mode and the arrive-early buffer.
   - Fixed items can't be skipped.
   - State tracks the session count (daily cap) and whether lunch has happened.
   - Costs cover travel minutes, venue hops, over-long walks and cabs.
   - Days with fewer options are solved first, so they get first pick of repeats.
5. **Plan B.** For each planned session, find alternatives feasible from the same predecessor to the same successor.
6. **Live replanning.** Re-solve the rest of a day from a (time, place) start. One routine covers new meetings, running late, full sessions and "what now?".

## The Events MCP server

The MCP server at `https://api.awsevents.com/mcp` is auto:Invent's main path to the attendee's official schedule. It's used in two ways:

- **The app** (`ScheduleGateway`) sends every schedule read and write through it first: GetSchedule, AssociateFavorites, DisassociateFavorite, CreatePersonalTime and DeletePersonalTime. Arguments are checked against each tool's published input schema. Each operation falls back to the typed REST client only if the MCP call can't go through, and Settings shows the counts and recent operations. Reservations use REST, and only after the attendee confirms in a dialog: the local app refuses reserve and cancel requests that aren't confirmed.
- **The concierge** connects its own Strands `McpClient` with the attendee's token each turn.
  - **Reads** (GetSchedule, GetSession, GetEvent, ListEvents) run freely.
  - **Writes** (favorites and personal time) are intercepted by a `BeforeToolCallEvent` hook that calls `event.interrupt()`. The run pauses, the web app shows an approval card, and the run resumes with the attendee's answer.
  - **Blocked:** ReserveSessions, CancelReservation and the bulk ListSessions are filtered out, and the hook cancels them if they ever appear.

## The concierge (Strands Agents SDK)

With Bedrock access, the local app runs a Strands agent: Claude via `BedrockModel`. It gets:

- **Tools.** auto:Invent's planner tools (including `propose_*` tools that return a reviewable plan diff, `api_time` for exact API timestamps, and `suggest_reservation` for Reserve buttons the attendee confirms), plus the Events MCP server tools above.
- **Memory.** A `MemoryManager` over a `FileMemoryStore`: local markdown files the attendee can inspect and delete. It includes `search_memory` and `add_memory` tools, per-turn memory injection and background fact extraction.
- **Conversation.** A `SessionManager` with `FileStorage` persists the conversation.

## Travel

A leg picks the first mode that arrives on time, in this order:

1. **Walk,** within your tolerance. Indoor routes count.
2. **re:Invent shuttle,** only between venues and to re:Play, and only during the published service hours (Sunday and Friday serve only some venues).
3. **Monorail,** free with your badge, with station access time and opening hours.
4. **Cab,** only when truly necessary: nothing else is on time, it's late at night after the monorail closes, an accessibility setting calls for it, or it's the airport. The leg always carries the reason.

Walks are timed by real routed paths: `data/paths.json` holds walking routes (sidewalks, footbridges) and driving routes (shuttles, cabs) between campus places, built from OpenStreetMap by `scripts/geodata/build-paths.mjs`. Where there's no routed path, an entrance-to-entrance distance with a walking detour factor stands in. Indoor connections between resorts keep their measured times, because casino interiors aren't mapped. Transit times also include timetable assumptions, and every time is labeled as an estimate.

The map draws each leg as the parts you travel differently: the walk to a station, the ride along the actual track, and the walk from the far station. Each mode has its own pattern, moving toward where you're going: footsteps for walking, cars with windows for the monorail, taxi checks for a cab, and dashes for the shuttle. The patterns are small images redrawn every frame (MapLibre `StyleImageInterface` with `line-pattern`). That's cheap at every zoom, where animating a dasharray re-lays out the line. With reduced motion, they're drawn still.

Trips that share a street are kept apart the way traffic is: each is drawn a few pixels to the right of its direction of travel, so a trip there and the trip back sit side by side, and trips heading the same way down the same street take parallel lanes. Beside the map, a route rail shows the day as a strip map: leave-by times, the stops on a trunk line, and each trip's stretch of trunk in its mode's pattern. On a phone, the rail is a sheet you pull up. Pointing at a trip in the rail or on the map lights it up and fades the rest. Everything on the map has a tooltip styled as a wayfinding sign: trips (each step, with the one you're on highlighted), stops (what you're doing there), venues and hotels, and monorail stations and the line.

## Data with provenance

`data/logistics-2026.json` holds the program, meals, shuttle, monorail and walking assumptions. Each has `source` (official, prior-year or assumption), `sourceUrl` and `asOf`. Attendees can override unofficial values in Settings. `data/campus.geo.json` and `data/transit/*.geo.json` are built by `scripts/geodata/fetch-osm.mjs` from OpenStreetMap (ODbL), and `data/paths.json` by `scripts/geodata/build-paths.mjs`.

## Security notes

- The local app binds to `127.0.0.1` and rejects requests whose `Host` isn't its own loopback address, which blocks DNS rebinding.
- Requests that change state also need a custom header and a same-origin `Origin`, so other websites can't trigger them.
- Tokens are stored `0600` in `~/.auto-invent/`. The refresh token is revoked on sign-out.
- Writing a plan only adds favorites. Removing one needs the attendee's confirmation for that session, and only a favorite auto:Invent added can be removed.
- Sync only edits personal-time entries tagged `(auto:Invent)`.
