# WeWish

Wish lists for family and friends. Stage 1 of the concept `WeWish_Konzeption_v2.docx` (29.11.26):
groups, one list per person (shared across groups), anonymous reservations, surprise mode,
holiday counters, RU/DE/EN, organizer tools.

## Structure

| Path | What |
|---|---|
| `docs/` | The website (GitHub Pages serves this folder). Plain HTML/CSS/JS, no build. |
| `docs/js/config.js` | **Only setting:** URL of the Apps Script web app. |
| `docs/js/app.js` | All screens and routes. |
| `docs/js/i18n/{ru,de,en}.js` | All texts. |
| `apps-script/Code.gs` | Server: data checks, keys, reservations. Bound to the Google Sheet. |
| `test/` | Local imitation of Google (gas-mock), dev server, backend tests, browser test of the 8 scenarios. |

## Routes

`#/new/<createKey>` create group · `#/g/<viewKey>` group · `#/edit/<editKey>` personal link ·
`#/admin/<adminKey>` organizer link · `#/my/<listId>` own list · `#/privacy`.
Personal, organizer and creation keys are stored in the browser and removed from the address bar.

## Local work

```
npm install            # playwright, only for tests
npm run dev            # http://localhost:8080 + prints the group-creation link
npm test               # backend tests + 8 scenarios in a phone-sized browser
```

## Rules for changes

- Every change: run `npm test` (concept, section 7: all scenarios on a test group).
- New texts go into all three i18n files.
- Server answers `{ok, data}` / `{ok:false, error}`; error codes are translated as `err_<code>`.
- Data is stored as text; text starting with `= + - @` gets a leading space (formula protection).
- Stage 2 (contributions, secret hints, e-mail reminders, Secret Santa) is not built yet;
  the sheet columns for it already exist (`claims.amount_eur`, `giver_name`, `note`, `email`, `remind_days`, sheet `santa`).
