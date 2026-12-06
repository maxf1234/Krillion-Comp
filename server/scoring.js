// Hybrid rarity: blend the built-in popularity order with what real players
// have actually answered, then turn rarity + speed into points.

// How many "imaginary" answers the built-in list is worth. Higher = the
// built-in order dominates for longer before real play data takes over.
const PRIOR_WEIGHT = 200;
// An answer this rare (1 in 500) or rarer gets full rarity points.
const RAREST_SHARE = 1 / 500;
const MAX_RARITY_POINTS = 100;
const MIN_RARITY_POINTS = 10;
const MAX_SPEED_POINTS = 50;

// Built-in share of an answer from its rank (Zipf-like: 1/rank).
function priorShare(rank, totalAnswers) {
  let harmonic = 0;
  for (let i = 1; i <= totalAnswers; i++) harmonic += 1 / i;
  return 1 / rank / harmonic;
}

// Estimated share of players who'd give this answer (0..1).
function answerShare(rank, totalAnswers, observedCount, observedTotal) {
  const prior = priorShare(rank, totalAnswers);
  return (PRIOR_WEIGHT * prior + observedCount) / (PRIOR_WEIGHT + observedTotal);
}

function rarityPoints(share) {
  const scaled = Math.log(1 / share) / Math.log(1 / RAREST_SHARE);
  const pts = Math.round(MAX_RARITY_POINTS * scaled);
  return Math.max(MIN_RARITY_POINTS, Math.min(MAX_RARITY_POINTS, pts));
}

function speedPoints(msRemaining, msTotal) {
  if (msTotal <= 0) return 0;
  const frac = Math.max(0, Math.min(1, msRemaining / msTotal));
  return Math.round(MAX_SPEED_POINTS * frac);
}

module.exports = {
  PRIOR_WEIGHT,
  MAX_RARITY_POINTS,
  MAX_SPEED_POINTS,
  priorShare,
  answerShare,
  rarityPoints,
  speedPoints,
};
