
/** @type {ReadonlySet<string>} */
export const PARKED = new Set([
  "money",
  "liveprices",
  "cart",
  "cookbook",
  "tableweek",
]);

/** @param {string} feature */
export function isParked(feature) {
  return PARKED.has(feature);
}
