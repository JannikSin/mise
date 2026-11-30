
/** @type {ReadonlySet<string>} */
export const PARKED = new Set([
  "liveprices",
  "cart",
]);

/** @param {string} feature */
export function isParked(feature) {
  return PARKED.has(feature);
}
