
import {
  isAddedSugar,
  isProcessedRedMeat,
  isRefinedGrain,
  isWholeGrain,
  plantSpeciesOf,
  processingTier,
  proteinSourceOf,
} from "./foodclass.js";
import { partOf } from "./synth.js";

/**
 * Every fact a bundle is allowed to score, and how to compute it from ONE
 * recipe. Each returns a 0..1 fraction, or null when the recipe carries no
 * @type {Record<string, (rows: any[]) => number | null>}
 */
export const FACTS = {
  /** share of substantive rows that are whole foods (tier 0) */
  wholeFoodShare: (rows) => frac(rows, (f) => processingTier(f) === 0),

  /** share of substantive rows that are industrially formulated (tier 2) */
  formulatedShare: (rows) => frac(rows, (f) => processingTier(f) === 2),

  /** of the grain rows, how many are whole */
  wholeGrainShare: (rows) => {
    const grains = rows.filter((r) => isWholeGrain(r.food) || isRefinedGrain(r.food));
    if (grains.length === 0) return null;
    return grains.filter((r) => isWholeGrain(r.food)).length / grains.length;
  },

  /** of the protein rows, how many are plant-sourced */
  plantProteinShare: (rows) => {
    const prot = rows.filter((r) => proteinSourceOf(r.food) !== null);
    if (prot.length === 0) return null;
    return prot.filter((r) => proteinSourceOf(r.food) === "plant").length / prot.length;
  },

  /** share of substantive rows that are an added sugar */
  addedSugarShare: (rows) => frac(rows, isAddedSugar),

  /** share of substantive rows that are processed red meat */
  processedRedMeatShare: (rows) => frac(rows, isProcessedRedMeat),
};

/** @param {any[]} rows @param {(food: string) => boolean} pred */
function frac(rows, pred) {
  if (rows.length === 0) return null;
  return rows.filter((r) => pred(r.food)).length / rows.length;
}

/**
 * The rows a food-quality judgment is entitled to look at: everything the
 * plate solver calls substantive, which is everything that is not flavor.
 * @param {Record<string, any>} recipe
 */
export function substantiveRows(recipe) {
  return (recipe?.ingredients ?? [])
    .filter((/** @type {any} */ i) => partOf(i) !== "flavor")
    .map((/** @type {any} */ i) => ({ food: String(i?.food ?? "").toLowerCase().trim() }))
    .filter((/** @type {any} */ r) => r.food);
}

/**
 * A bundle names facts and weights. Refuse one that names a fact this
 * scorer cannot compute, rather than scoring it zero and pretending.
 * @param {Record<string, any>} bundle
 * @returns {string[]} the problems, empty when the bundle is scoreable
 */
export function validateBundle(bundle) {
  const problems = [];
  if (!bundle || typeof bundle !== "object") return ["bundle is not an object"];
  if (!bundle.id) problems.push("bundle has no id");
  const weights = bundle.weights ?? {};
  if (Object.keys(weights).length === 0) problems.push("bundle scores nothing");
  for (const k of Object.keys(weights)) {
    if (!(k in FACTS)) problems.push(`bundle scores "${k}", which no fact computes`);
    if (!Number.isFinite(Number(weights[k]))) problems.push(`weight for "${k}" is not a number`);
  }
  return problems;
}

/**
 * Score one recipe under one bundle, 0..100.
 * @param {Record<string, any>} bundle
 * @param {Record<string, any>} recipe
 * @returns {{ score: number, breakdown: Record<string, number>, applied: string[] }}
 */
export function scoreRecipe(bundle, recipe) {
  const rows = substantiveRows(recipe);
  /** @type {Record<string, number>} */
  const breakdown = {};
  const applied = [];
  let total = 0;
  let weightSum = 0;
  for (const [fact, rawWeight] of Object.entries(bundle?.weights ?? {})) {
    const fn = FACTS[fact];
    if (!fn) continue;
    const v = fn(rows);
    if (v === null) continue;
    const w = Number(rawWeight);
    // a NEGATIVE weight means "less is better" (added sugar, formulated
    // share); the fact stays a plain fraction and the bundle owns the sign
    const contribution = w >= 0 ? v * w : (1 - v) * -w;
    breakdown[fact] = Math.round(v * 1000) / 1000;
    applied.push(fact);
    total += contribution;
    weightSum += Math.abs(w);
  }
  const score = weightSum === 0 ? 0 : Math.round((total / weightSum) * 100);
  return { score, breakdown, applied };
}

/**
 * Rank a whole bank under a bundle, highest score first, id as a stable
 * tiebreak so the same bank always yields the same ranking.
 * @param {Record<string, any>} bundle
 * @param {Record<string, any>[]} recipes
 * @returns {{ id: string, score: number }[]}
 */
export function rankBank(bundle, recipes) {
  return recipes
    .map((r) => ({ id: String(r.id), score: scoreRecipe(bundle, r).score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/**
 * THE COUNCIL'S TEST, and the thing P12 is actually proven by.
 * @param {Record<string, any>} bundleA
 * @param {Record<string, any>} bundleB
 * @param {Record<string, any>[]} recipes
 * @param {number} [passMark] the pass/fail line, 0..100
 * @returns {{ rho: number, crossings: number, n: number }}
 */
export function rankAgreement(bundleA, bundleB, recipes, passMark = 50) {
  const a = rankBank(bundleA, recipes);
  const b = rankBank(bundleB, recipes);
  const rankA = new Map(a.map((r, i) => [r.id, i]));
  const rankB = new Map(b.map((r, i) => [r.id, i]));
  const ids = [...rankA.keys()];
  const n = ids.length;
  if (n < 2) return { rho: 1, crossings: 0, n };
  let d2 = 0;
  for (const id of ids) {
    const d = /** @type {number} */ (rankA.get(id)) - /** @type {number} */ (rankB.get(id));
    d2 += d * d;
  }
  // Spearman without tie correction. Ties inflate rho slightly, which makes
  // this CONSERVATIVE for our purpose: it is harder to pass, not easier.
  const rho = 1 - (6 * d2) / (n * (n * n - 1));
  const scoreA = new Map(a.map((r) => [r.id, r.score]));
  const scoreB = new Map(b.map((r) => [r.id, r.score]));
  let crossings = 0;
  for (const id of ids) {
    const pa = /** @type {number} */ (scoreA.get(id)) >= passMark;
    const pb = /** @type {number} */ (scoreB.get(id)) >= passMark;
    if (pa !== pb) crossings += 1;
  }
  return { rho: Math.round(rho * 1000) / 1000, crossings, n };
}

/**
 * Week-level floors, which is the shape the engine did not previously have:
 * the incumbent bundle enforces per-DAY food-group floors, and a bundle whose
 * @param {Record<string, any>} bundle
 * @param {Record<string, any>[]} weekRecipes
 * @returns {{ distinctPlantSpecies: number, meets: Record<string, boolean> }}
 */
export function scoreWeek(bundle, weekRecipes) {
  /** @type {Set<string>} */
  const species = new Set();
  for (const r of weekRecipes) {
    for (const row of substantiveRows(r)) {
      const s = plantSpeciesOf(row.food);
      if (s) species.add(s);
    }
  }
  /** @type {Record<string, boolean>} */
  const meets = {};
  const floors = bundle?.weekFloors ?? {};
  if (Number.isFinite(Number(floors.distinctPlantSpecies))) {
    meets.distinctPlantSpecies = species.size >= Number(floors.distinctPlantSpecies);
  }
  return { distinctPlantSpecies: species.size, meets };
}
