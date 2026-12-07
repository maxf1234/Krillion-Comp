# Content guide (for the daily content bot and for humans)

Nebulous grows its prompt pack every day. A scheduled Claude Code session follows
this guide, so **edit this file to steer what gets added**. The session reads it
fresh on every run.

## Each daily run

1. Run `npm ci`, then `npm run prompts` to see every category, smallest first.
2. **Add 2 new categories** (see "Good prompts" below), each with **at least 150 answers**.
3. **Expand the 3 smallest existing categories** that aren't marked complete, by about
   50–100 genuinely new answers each, appended at the end of the file (they are deep
   cuts, so they belong at the bottom). If a category has no more real answers to
   add, mark it `complete: yes` instead of padding it.
4. Run `npm run prompts` and `npm test`. Both must pass. Fix anything that fails.
5. Commit only files in `server/prompts/` (plus the run log below) and push to `main`.
   Railway deploys `main` automatically.
6. Add one line to the run log at the bottom of this file:
   date, categories added, categories expanded, new answer total.

Never change game code, tests, or this file's rules section during a run. If
something outside `server/prompts/` looks broken, stop and leave it alone.

## File format

One file per category: `server/prompts/<id>.txt` (lowercase-with-hyphens id).

```
# Name a breakfast cereal
fillers: cereal
Cheerios
Frosted Flakes
Grape-Nuts|Grape Nuts
-- deep cuts
Kix
```

- Line 1 is the prompt, shown to players exactly as written.
- `fillers:` lists words players may add or leave off ("cereal", "dog", "cheese").
  Only use words that would never be a whole answer by themselves.
- `complete: yes` means the list already has every real answer (chemical
  elements, constellations). Never expand those.
- **Order matters: most common answer first, rarest last.** This order is the
  starting rarity score. Put the 10–20 answers most people would say first, in
  order, then progressively rarer ones.
- Alternate spellings and aliases go on one line separated by `|`; the first is
  the name shown to players (`Tyrannosaurus rex|T rex|T-rex`).
- `--` starts a comment line. Duplicates are ignored, but don't add them on purpose.

## Good prompts

- Open-ended "Name a …" prompts with **hundreds of valid answers** that range
  from obvious to obscure. That spread is what makes rare answers fun.
  Good: "Name a type of pasta", "Name a breed of cat", "Name a city in Italy".
  Bad: "Name a primary color" (too few), "Name a word" (too many to list).
- Answers must be checkable facts, not opinions ("Name a good movie" is bad).
- Family friendly. No real private individuals, slurs, sexual content, or
  divisive/political topics. Fictional universes are fine in moderation.
- Don't duplicate an existing category; check `npm run prompts` first.
- Mix it up across days: food, animals, places, science, sports, pop culture,
  everyday objects, history, nature, words and language.

## Good answers

- **Accuracy over volume.** Only add answers you are confident are real and fit
  the prompt. When unsure, leave it out.
- Prefer the name people would type: "Golden retriever", not
  "Golden Retriever (dog breed)". Add common alternate spellings with `|`.
- No near-duplicate entries that differ by one or two letters (e.g. "Colour"
  and "Color"); use `|` aliases instead. Autocorrect allows 1–2 letter typos,
  so near-identical separate answers make it ambiguous.
- Keep each line under 40 characters.

## Run log

<!-- The content bot appends one line per run below. -->
