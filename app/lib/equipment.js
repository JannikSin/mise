
/**
 * Everything a recipe may require or a kitchen may declare. Kept small on
 * purpose: every entry is a thing whose ABSENCE genuinely stops you cooking.
 * @type {{ id: string, label: string, note?: string }[]}
 */
export const EQUIPMENT = [
  { id: "stovetop", label: "Stove or hot plate", note: "any working burner" },
  { id: "oven", label: "Oven" },
  { id: "microwave", label: "Microwave" },
  { id: "skillet", label: "Skillet or frying pan" },
  { id: "saucepan", label: "Saucepan", note: "small or medium, with a lid" },
  { id: "pot", label: "Large pot or stockpot" },
  { id: "dutch-oven", label: "Dutch oven", note: "unlocks braises; also counts as a pot" },
  { id: "sheet-pan", label: "Sheet pan" },
  { id: "baking-dish", label: "Baking dish" },
  { id: "muffin-tin", label: "Muffin tin", note: "12-cup; the protein muffins bake in it" },
  { id: "loaf-pan", label: "Loaf pan", note: "unlocks the loaf form of the bakes" },
  { id: "freezer", label: "Freezer space", note: "for batch dinners and baked-snack stock" },
  { id: "wok", label: "Wok", note: "counts as a skillet" },
  { id: "blender", label: "Blender", note: "smoothies need this" },
  { id: "food-processor", label: "Food processor" },
  { id: "rice-cooker", label: "Rice cooker" },
  { id: "air-fryer", label: "Air fryer", note: "many halls ban these, check first" },
  { id: "slow-cooker", label: "Slow cooker" },
  { id: "pressure-cooker", label: "Pressure cooker or Instant Pot", note: "also counts as a pot" },
  {
    id: "toaster-oven",
    label: "Toaster oven",
    note: "counts as an oven, but a full sheet pan may not fit",
  },
  { id: "grill", label: "Grill or grill pan" },
  { id: "steamer", label: "Steamer basket" },
];

/** @type {Set<string>} */
export const EQUIPMENT_IDS = new Set(EQUIPMENT.map((e) => e.id));

/**
 * Owning the key satisfies every need in the value.
 * @type {Record<string, string[]>}
 */
export const SATISFIES = {
  "dutch-oven": ["pot", "saucepan"],
  "pressure-cooker": ["pot", "saucepan"],
  pot: ["saucepan"],
  wok: ["skillet"],
  "toaster-oven": ["oven"],
};

/**
 * Everything a declared kitchen can do, including by substitution.
 * @param {string[] | null | undefined} owned
 * @returns {Set<string>}
 */
export function capabilities(owned) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const item of owned ?? []) {
    const id = String(item ?? "").trim();
    if (!id) continue;
    out.add(id);
    for (const also of SATISFIES[id] ?? []) out.add(also);
  }
  return out;
}

/**
 * Can this kitchen cook this recipe?
 * @param {string[] | null | undefined} owned what the kitchen HAS
 * @param {string[] | null | undefined} needs what the recipe REQUIRES
 * @returns {boolean}
 */
export function canMake(owned, needs) {
  if (!Array.isArray(owned)) return true;
  const have = capabilities(owned);
  return (needs ?? []).every((n) => have.has(String(n)));
}

/**
 * What a recipe needs that this kitchen cannot do, for a UI that explains
 * itself instead of silently dropping food.
 * @param {string[] | null | undefined} owned
 * @param {string[] | null | undefined} needs
 * @returns {string[]}
 */
export function missingFor(owned, needs) {
  if (!Array.isArray(owned)) return [];
  const have = capabilities(owned);
  return (needs ?? []).filter((n) => !have.has(String(n)));
}

/**
 * THE EXPANDING HALF, and the reason this is a feature rather than a filter.
 * @param {string[] | null | undefined} owned
 * @param {{ equipment?: string[] }[]} recipes
 * @returns {{ id: string, label: string, unlocks: number }[]}
 */
export function unlockCounts(owned, recipes) {
  const current = Array.isArray(owned) ? owned : [];
  const base = recipes.filter((r) => canMake(current, r.equipment)).length;
  const out = [];
  for (const e of EQUIPMENT) {
    if (current.includes(e.id)) continue;
    const withIt = recipes.filter((r) => canMake([...current, e.id], r.equipment)).length;
    const unlocks = withIt - base;
    if (unlocks > 0) out.push({ id: e.id, label: e.label, unlocks });
  }
  return out.sort((a, b) => b.unlocks - a.unlocks || a.label.localeCompare(b.label));
}

/**
 * Keep only ids this app knows, so a typo or a stale field can never silently
 * exclude every recipe in the bank.
 * @param {unknown} raw
 * @returns {string[]}
 */
export function normalizeEquipment(raw) {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(raw.map((x) => String(x ?? "").trim()).filter((x) => EQUIPMENT_IDS.has(x))),
  ].sort();
}
