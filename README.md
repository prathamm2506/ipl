## IPL Auction Room — Multiplayer (v4)

Play the IPL auction with friends in real time. Each friend claims a franchise; every unclaimed franchise is run by the AI.

```
server/            Node + Express + Socket.IO (the "brain" — runs the auction, timer, AI, validation)
  index.js         HTTP + WebSocket entry point, room registry, serves /dist in production
  engine/Room.js   Auction state machine (lobby → retention → auction → nominations → accelerated → final → coaches → xi → complete)
  engine/ai.js     AI valuation + tricks (price-pushing, late sniping, walk-away points, saving for targets)
  engine/rules.js  Purse, squad limits, bid ladder, retention slabs, RTM
  engine/coaches.js Coaching staff: hiring rules, ₹20 Cr staff budget, AI picks, rating boosts
  engine/season.js Season rating (18-man squad + coaches), title odds, simulated season, awards
  engine/stats.js  Ball-by-ball scorecards for the simulated season → player leaderboards
  data/players.js  Player database (edit ratings / squads here)
  data/teams.js    Franchises, colours, AI personalities, 2026 purses
  data/coaches.js  Coach pool — retired players (edit names / ratings / fees here)
client/            React (Vite) UI — Neo Brutalism theme; a live view of server state
test/              Headless full-auction simulation + socket wiring checks
render.yaml        One-click Render deployment
```

### Run locally
npm install
npm run dev          # server on :3001 + client on :5173 (proxied)
Open http://localhost:5173. Friends on the same Wi-Fi can open http://<your-PC-IP>:5173.
Production-style run: npm run build && npm start → http://localhost:3001
Tests: npm test

### Deploy to Render (free)
- Push this folder to a GitHub repo.
- Render → **New → Blueprint** → pick the repo (uses render.yaml), or **New → Web Service** with:
- Build command: npm install && npm run build
- Start command: npm start
- Health check path: /health
- Share https://<your-service>.onrender.com/?room=CODE with friends.
Notes: free instances sleep after ~15 min idle (first visit takes ~1 min to wake), and rooms live in memory, so a restart/redeploy ends running auctions.

### How to play
- Host creates a room → shares the link/code → everyone picks a team → host chooses Mega/Mini, timer, AI difficulty → Start.
- Retention: Mega = pick up to 6 from your 2024 squad (slab costs, RTM cards = 6 − retained). Mini = keep/release from your 2026 squad.
- Bidding: B = bid next increment, P = pass, Jump buttons, custom amount. Turn on **Auto-pass** to fly through players you don't want.
- If you disconnect, the AI runs your team (or auto-passes — host setting) until you rejoin from the same browser.

#### New in v5
- **Playing XI + season:** after the auction every team picks a Playing XI (11 players, max 4 overseas, at least 1 keeper, at least 5 bowling options). AI teams pick instantly; humans have a timer (lobby setting) and the host can reveal early. 3,000 seasons are simulated for title odds, and one full season (league + IPL playoffs) crowns the champion with awards.
- **Skip player:** press **S** / ⏭. When every human still in the lot skips, the AI bidding finishes instantly and you jump straight to SOLD / UNSOLD.
- **Tougher AI:** per-game wishlists, scarcity awareness, late-auction purse pressure, jump bids, faster counters, heated bidding wars.
- **Different every game:** AI retentions (mega) and releases (mini) use random strategies, player form and AI personalities vary per game.
- Files: server/engine/xi.js and client/src/xi.js are the same XI logic (CommonJS / ESM) — keep them in sync. server/engine/season.js runs the season simulation.

#### New in v6
- **All 18 players decide the winner:** each franchise plays the season with an 18-man squad — its Playing XI plus the 7 best-rated players it left out (the reserves). Batting and bowling ratings are 80% Playing XI and 20% reserves (best 4 batting + best 4 bowling options among the 7); an empty reserve slot counts as a replacement-level call-up. Title odds, the simulated season and the auto-picked XI all use this 18-man rating. The Playing XI screen shows your reserves and the live season rating.
- **Coaching staff:** right after the auction every franchise hires 4 coaches — head, batting, bowling and fielding coach — from a pool of retired players (server/data/coaches.js). Each franchise gets an **extra ₹20 Cr** for staff (the auction purse is not touched) and each coach can join only one franchise. Head and fielding coaches lift the overall rating, the batting and bowling coach lift batting and bowling (a 95-rated coach is worth +1.5 / +0.75 overall or +2.0 batting / bowling). A reserve rule makes sure every franchise can always complete its staff within the budget, so a second big name may only become affordable once others have hired. AI franchises hire live during the window; humans can hire, release, auto-fill and lock in; anything left empty at the deadline (lobby setting `coachSeconds`, default 120 s) is auto-filled. The host can pause or skip ahead.
- **Player leaderboards:** every match of the official simulated season (league + playoffs) gets a ball-by-ball scorecard. Each match a franchise fields 11 of its 18 — reserves come in when an XI player is rested. Results show the top 5 for **highest runs, most wickets, most dot balls, most catches, Emerging Player of the Season** (age 23 or under, ranked on impact points) and **Super Striker of the Season** (highest strike rate, minimum 100 balls faced). Match results still come from the team ratings; the scorecards only produce the individual numbers.
- Files: server/engine/coaches.js + server/data/coaches.js (staff), server/engine/stats.js (scorecards + leaderboards), client/src/components/Coaches.jsx + client/src/staff.css (UI).
