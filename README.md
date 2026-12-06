# Nebulous

**Find the answer no one else would.** Nebulous is a 2-player online duel in deep space. You and an opponent get the same prompt, for example *"Name a fruit,"* and each of you has **one answer** and **25 seconds** before the star goes supernova. Rarer answers score more, and faster answers score more too.

## How scoring works

| Part | Points | How |
|---|---|---|
| Rarity | 10–100 | Based on how few people give that answer. "Apple" ≈ 25, "Jabuticaba" ≈ 93. |
| Speed | 0–50 | Proportional to the time left when you lock in. |
| Invalid / no answer | 0 | No penalty beyond that. |

Rarity is a **hybrid**:
1. Each prompt starts from a built-in list ordered from most common to rarest.
2. Every valid answer players give is recorded in `data/stats.json`.
3. Rarity gradually shifts toward real player behavior. If everyone starts saying "Durian," it stops being rare.

Answer checking ignores capitals, punctuation, accents, "the/a/an" and plurals. It also forgives small typos: one for 4–7 letter answers, two for longer ones. Known aliases count too (`Luna` → Moon, `Pitaya` → Dragon fruit).

## Features

- **Private rooms**: create a room and share the 4-letter code or the `/r/CODE` link.
- **Quick match**: get paired with the next player who's also searching.
- **Host settings**: 3, 5, 7 or 10 rounds, and whether to open with the Daily Transmission.
- **Daily Transmission**: one prompt per UTC day, the same for everyone.
- **Live opponent feed**: see when your opponent is typing and when they've locked in. You never see their actual answer.
- **Reveal screen**: rarity tier (Stardust → Moon → Comet → Nebula → Distant galaxy), "1 in X" odds, the most common answers, and rare answers you could have said.
- **Reconnects**: a dropped player has 20 seconds to come back to their seat. A refresh resumes automatically.
- **Rematch**: one click, once both players agree.
- 31 prompt categories with about 1,800 answers in `server/categories.js`.

## Run it

Needs Node.js 18+.

```bash
npm install
npm start
```

Open http://localhost:3000 in two browser windows, or on two devices on the same network.

```bash
npm test
```

The tests cover answer matching, scoring, and full two-player matches over real WebSockets.

## Deploy

Nebulous is a single Node process, so it runs anywhere that runs Node with WebSockets (Render, Railway, Fly.io, a VPS…).

- Start command: `npm start`
- `PORT`: the port to listen on (most hosts set this for you).
- `STATS_FILE`: where to keep learned rarity data. The default is `data/stats.json`. Point this at a persistent disk if your host wipes the filesystem on redeploys.
- Health check: `GET /healthz`

Game state lives in memory, so run a **single instance**.

## Adding prompts

Add an entry to `server/categories.js`:

```js
{
  id: 'cereal',
  prompt: 'Name a breakfast cereal',
  answers: ['Cheerios', 'Frosted Flakes', /* … most common first … */ 'Grape-Nuts|Grape Nuts'],
}
```

List answers **most common first**; that order is the starting rarity. Put alternate spellings on one line separated by `|`. Run `npm test` afterward, since it checks that every answer matches itself.

## Project layout

```
server/
  index.js       HTTP + WebSocket server
  game.js        rooms, quick match, rounds, reconnects
  matcher.js     typo-tolerant answer matching
  scoring.js     hybrid rarity + speed scoring
  stats.js       learned answer counts (JSON file)
  categories.js  prompt pack
public/          web client (no build step)
test/            node:test suites
```
