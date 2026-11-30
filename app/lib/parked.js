
/** @type {ReadonlySet<string>} */
export const PARKED = new Set([
  "liveprices",
]);

/** @param {string} feature */
export function isParked(feature) {
  return PARKED.has(feature);
}
