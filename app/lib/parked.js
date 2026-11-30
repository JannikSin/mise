
/** @type {ReadonlySet<string>} */
export const PARKED = new Set([
  "menu",
  "money",
  "liveprices",
  "cart",
  "cookbook",
  "dinnerchat",
  "tableweek",
]);

/** @param {string} feature */
export function isParked(feature) {
  return PARKED.has(feature);
}
