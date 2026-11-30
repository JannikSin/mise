
import { seatScreen } from "./tables.js";

/**
 * Per-profile reasons not to seat each person on one dish.
 * @param {Record<string, any> | null | undefined} recipe
 * @param {Record<string, any>[]} profiles each with a string `id`
 * @param {(id: string) => Promise<any>} readTargets resolves null on a failed read
 * @returns {Promise<Record<string, string[]>>}
 */
export async function screenSeats(recipe, profiles, readTargets) {
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const p of profiles) out[p.id] = seatScreen(recipe, await readTargets(p.id));
  return out;
}
