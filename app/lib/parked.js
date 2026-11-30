
/** @type {ReadonlySet<string>} */
export const PARKED = new Set([
  "menu",
  "remedies",
  "occasions",
  "money",
  "liveprices",
  "cart",
  "cookbook",
  "dinnerchat",
  "tour",
  "tableweek",
]);

/** @param {string} feature */
export function isParked(feature) {
  return PARKED.has(feature);
}
