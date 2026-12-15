# v6 change set — 18-man season rating, coaching staff, player leaderboards

Copy these files over `ipl-main/` (the project with the trade-window files already applied). No new npm packages.

| File | Status | What changed |
|---|---|---|
| server/engine/xi.js | updated | `evaluateSquad` (XI 80% + 7 reserves 20%), `reservesOf`, `withCoaching`; auto-XI now optimises the 18-man rating |
| client/src/xi.js | updated | Same code as the server file (ESM export) |
| server/engine/season.js | updated | Ratings from the 18-man squad + coaching staff; records fixtures; builds leaderboards; "Deepest 18-man squad" award |
| server/engine/stats.js | **new** | Ball-by-ball scorecards for the official season → runs, wickets, dot balls, catches, emerging player, super striker |
| server/engine/coaches.js | **new** | Hiring rules, ₹20 Cr staff budget, reserve rule, AI picks, rating boosts |
| server/data/coaches.js | **new** | 48 retired players (12 per role) with coaching ratings and fees |
| server/engine/Room.js | updated | New `coaches` phase between the auction and the Playing XI; hire / release / auto-fill / lock / host skip; pause support; staff in public state |
| server/index.js | updated | Coach pool in the catalog; `coach:hire`, `coach:release`, `coach:auto`, `coach:lock`, `coach:force` events |
| client/src/App.jsx | updated | Routes the `coaches` phase to the new screen |
| client/src/components/Coaches.jsx | **new** | Coaching-staff screen |
| client/src/components/PlayingXI.jsx | updated | Live season rating (18-man squad + staff), reserves list |
| client/src/components/Results.jsx | updated | Player leaderboards, XI / reserves / staff columns, reserves + staff in team detail, exports |
| client/src/staff.css | **new** | Styles for the staff screen and leaderboards |
| test/simulate.js | updated | Plays the coaching phase and checks staff, 18-man ratings and leaderboards |
| test/socket-wiring.js | updated | Coach catalog + coach events |
| README.md | updated | v6 notes |

Note: the trade-feature `Room.js` / `index.js` called `XI.homeGroundOf`, `XI.autoExtras` and `XI.validateExtras`
(captain / Impact Player / home ground), which do not exist in the project's `xi.js`. Those calls are removed here,
so the Playing XI step works with the existing `xi.js` and `PlayingXI.jsx`.
