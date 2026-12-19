# Methodology — AI Film Festivals & Open Calls

This repository is a daily public mirror of the verified open calls, recurring festival directory, and deadline calendar published on **[TAKE.HK](https://take.hk/en/opportunities/)**.

## 1. Data Sources (One-Way Public Mirror)

All data is pulled strictly from public, already-published endpoints on `https://take.hk`:
- `https://take.hk/api/opportunities.json` — Live open calls, platform contests, and submission deadlines.
- `https://take.hk/api/home-bundle.json?lang=en` — Verified featured open calls with prize pools, entry fee verification, and time-zone qualified deadlines.
- `https://take.hk/en/opportunities/library/` — Recurring AI film festival directory (structured JSON-LD `ItemList`).
- `https://take.hk/en/opportunities.ics` — Subscribable iCalendar feed of upcoming deadlines.

## 2. Verification & Labelling Discipline

1. **No Unverified Claims as Fact**
   - Entry fees whose `fee_status` is `not_verified` are explicitly displayed as `TBC (unverified)` — never guessed as "Free".
   - Deadlines with `deadline_tz_status: "timezone_unknown"` are explicitly noted as timezone TBC; always confirm exact cutoff times on the organiser's official page.
2. **Open vs. Stale Separation**
   - `open` opportunities appear in the active tables and CSV export (`data/opportunities-open.csv`).
   - `stale` opportunities (unconfirmed or past-check items) are retained in `data/opportunities.json` with `status: "stale"` and excluded from the active open-calls table.
3. **Privacy & Editorial Boundaries**
   - Public official URLs and TAKE.HK detail links only. No personal emails, private contact lists, or internal candidate ledgers are ever included.
4. **Fail-Closed Sync**
   - If any upstream check fails schema validation or red-line assertions, the sync aborts without overwriting previously verified files.
