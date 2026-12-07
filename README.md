# Nebulous

**Find the answer no one else would.** Nebulous is an online rare-answer party game set in deep space, for **2 or more players with no upper limit**. Everyone gets the same prompt, for example *"Name a fruit,"* and each player locks in **one answer** before the star goes supernova after **25 seconds**. Rarer answers score more, and faster answers score more too.

## How scoring works

| Part | Points | How |
|---|---|---|
| Rarity | 10–100 | Based on how few people give that answer. "Apple" ≈ 25, "Jabuticaba" ≈ 93. |
| Speed | 0–50 | Proportional to the time left when you lock in. |
| No answer | 0 | Invalid answers are rejected right away, so you can try again until time runs out. |

Rarity is a **hybrid**:
1. Each prompt starts from a built-in list ordered from most common to rarest.
2. Every valid answer players give is recorded in `data/stats.json`.
3. Rarity gradually shifts toward real player behavior. If everyone starts saying "Durian," it stops being rare.

### Answer checking

Forgiving about formatting, strict about spelling:

- **Ignored:** capitals, accents, punctuation, spaces and hyphens, "the/a/an", and plurals. "Spider man", "spider-man" and "Spiderman" all count.
- **Filler words** for the prompt are optional ("beagle dog", "gouda cheese", "professor Snape"), and word order doesn't matter ("retriever golden").
- **Aliases** count: `Luna` → Moon, `T rex` → Tyrannosaurus rex, `UK` → United Kingdom.
- **Autocorrect only for small typos:** 1 letter off for answers of 4–7 letters, at most 2 letters off for longer ones, and none for 1–3 letter answers. Swapped letters count as one ("Jupietr" → Jupiter). The player sees what their answer was corrected to.
- **No partial answers:** "Bedlington" doesn't count for Bedlington terrier.
- **"Did you mean…?"** appears only when a 1–2 letter typo is ambiguous ("Baetball" → Basketball or Baseball?).
- **Invalid answers** are rejected immediately so you can retry before the supernova.

## Features

- **Any number of players (2+)**: no cap by default. Set `MAX_PLAYERS` if you want one.
- **Private rooms**: create a room and share the 4-letter code or the `/r/CODE` link. People can join even mid-match; they watch the current round and play from the next one.
- **Quick match**: joins an open public room. Once 2 players are in, it launches after 10 seconds, and anyone else searching in that window joins too.
- **Host settings**: 3, 5, 7 or 10 rounds, and whether to open with the Daily Transmission. If the host leaves, another player becomes host.
- **Daily Transmission**: one prompt per UTC day, the same for everyone.
- **Live feed**: see who's typing and who's locked in. You never see other players' answers.
- **Reveal screen**: everyone ranked for the round, with rarity tier (Stardust → Moon → Comet → Nebula → Distant galaxy), "1 in X" odds, the most common answers, and rare answers you could have said.
- **Final standings** for all players, plus a recap of your answers against each round's best.
- **Reconnects**: a dropped player has 20 seconds to come back to their seat. A refresh resumes automatically.
- **Play again**: starts once everyone in the room is ready.
- **43 prompt categories with 11,500+ answers** in `server/prompts/`.

## Run it

Needs Node.js 18+.

```bash
npm install
npm start
```

Open http://localhost:3000 in two or more browser windows, or on devices on the same network.

```bash
npm test
```

The tests cover answer matching, scoring, and full two-player matches over real WebSockets.

## Deploy

Nebulous is a single Node process, so it runs anywhere that runs Node with WebSockets (Render, Railway, Fly.io, a VPS…).

- Start command: `npm start`
- `PORT`: the port to listen on (most hosts set this for you).
- `MAX_PLAYERS`: optional cap on players per room. Leave it unset for no limit.
- `STATS_FILE`: where to keep learned rarity data. The default is `data/stats.json`. Point this at a persistent disk if your host wipes the filesystem on redeploys.
- Health check: `GET /healthz`

Game state lives in memory, so run a **single instance**.

## Adding prompts

Each category is a plain text file in `server/prompts/`, and the file name is the category id. For example, `server/prompts/cereal.txt`:

```
# Name a breakfast cereal
fillers: cereal
Cheerios
Frosted Flakes
Grape-Nuts|Grape Nuts
-- deep cuts
Kix
```

- The first line is the prompt.
- `fillers:` lists words players may add or leave off.
- List answers **most common first**; that order is the starting rarity.
- Put alternate spellings on one line, separated by `|`.
- Lines starting with `--` are comments.
- Duplicates are ignored, so you can safely append more answers.

Run `npm run prompts` (a size and health report) and `npm test` afterward. The tests check that every answer matches itself.

### Daily content bot

A scheduled Claude Code session runs once a day. It adds new categories, expands the smallest ones, runs the tests, and pushes to `main`, where Railway deploys it. It follows [CONTENT_GUIDE.md](CONTENT_GUIDE.md); edit that file to steer what it adds. Each run adds a line to the run log at the bottom of the guide.

## Project layout

```
server/
  index.js       HTTP + WebSocket server
  game.js        rooms, quick match, rounds, reconnects
  matcher.js     typo-tolerant answer matching
  scoring.js     hybrid rarity + speed scoring
  stats.js       learned answer counts (JSON file)
  categories.js  loads the prompt pack
  prompts/       one .txt file per category
public/          web client (no build step)
test/            node:test suites
```
