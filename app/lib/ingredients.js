
/** @typedef {"mass" | "volume" | "count"} Dimension */

/**
 * Unit spellings the bank actually uses, mapped to one canonical unit per
 * meaning. This alone collapses onion's five spellings and egg's four.
 * @type {Record<string, string>}
 */
const UNIT_ALIASES = {
  // count: a thing you pick up. Size words lose their size, which is correct
  // for a shopping list ("2 large onions" and "2 onions" buy the same bag).
  each: "each",
  unit: "each",
  units: "each",
  whole: "each",
  piece: "each",
  pieces: "each",
  small: "each",
  medium: "each",
  large: "each",
  head: "each",
  heads: "each",
  stalk: "each",
  stalks: "each",
  bunch: "each",
  bunches: "each",
  sprig: "each",
  sprigs: "each",
  bag: "each",
  bags: "each",
  clove: "clove",
  cloves: "clove",
  can: "can",
  cans: "can",
  slice: "slice",
  slices: "slice",
  scoop: "scoop",
  scoops: "scoop",
  pita: "each",
  pitas: "each",
  egg: "each",
  eggs: "each",
  // mass
  g: "g",
  gram: "g",
  grams: "g",
  kg: "kg",
  oz: "oz",
  ounce: "oz",
  ounces: "oz",
  lb: "lb",
  lbs: "lb",
  pound: "lb",
  pounds: "lb",
  // volume
  ml: "ml",
  l: "l",
  liter: "l",
  liters: "l",
  tsp: "tsp",
  teaspoon: "tsp",
  teaspoons: "tsp",
  tbsp: "tbsp",
  tablespoon: "tbsp",
  tablespoons: "tbsp",
  cup: "cup",
  cups: "cup",
  pinch: "pinch",
  pinches: "pinch",
  "fl oz": "fl oz",
  qt: "qt",
  quart: "qt",
  quarts: "qt",
  litre: "l",
  litres: "l",
  gal: "gal",
  gallon: "gal",
  gallons: "gal",
  pt: "pt",
  pint: "pt",
  pints: "pt",
};

/** Teaspoons in one US cup, exactly, by definition. The volume base unit is
 * the teaspoon, so this is the bridge to any per-cup weight in FOOD_UNITS. */
const TSP_PER_CUP = 48;

/** One US teaspoon in millilitres, exactly, by definition. */
const ML_PER_TSP = 4.92892159375;

/**
 * Canonical unit to its dimension and size in that dimension's base.
 * @type {Record<string, { dim: Dimension, per: number }>}
 */
const UNIT_BASE = {
  g: { dim: "mass", per: 1 },
  kg: { dim: "mass", per: 1000 },
  oz: { dim: "mass", per: 28.349523125 },
  lb: { dim: "mass", per: 453.59237 },
  tsp: { dim: "volume", per: 1 },
  tbsp: { dim: "volume", per: 3 },
  cup: { dim: "volume", per: 48 },
  "fl oz": { dim: "volume", per: 6 },
  qt: { dim: "volume", per: 192 },
  pt: { dim: "volume", per: 96 },
  gal: { dim: "volume", per: 768 },
  // a pinch is 1/16 tsp by the usual convention. It only ever appears on
  // spices, where it rounds away against the tsp figures it merges into.
  pinch: { dim: "volume", per: 0.0625 },
  ml: { dim: "volume", per: 1 / ML_PER_TSP },
  l: { dim: "volume", per: 1000 / ML_PER_TSP },
  each: { dim: "count", per: 1 },
  clove: { dim: "count", per: 1 },
  can: { dim: "count", per: 1 },
  slice: { dim: "count", per: 1 },
  scoop: { dim: "count", per: 1 },
  box: { dim: "count", per: 1 },
};

/**
 * Free-text food names that mean the same thing. Deliberately short: only
 * pairs verified in the bank, because over-merging is the worse failure.
 * @type {Record<string, string>}
 */
const NAME_ALIASES = {
  oats: "rolled-oats",
  "broccoli-florets": "broccoli",
  mushrooms: "mushroom",
  cilantro: "fresh-cilantro",
  parsley: "fresh-parsley",
  butter: "unsalted-butter",
  "chili-flakes": "red-pepper-flakes",
  "sesame-oil": "toasted-sesame-oil",
  "whole-wheat-pita-bread": "whole-wheat-pita",
  "frozen-mango-chunks": "frozen-mango",
  "celery-stalk": "celery",
  "green-onion": "scallion",
  "spring-onion": "scallion",
  "garbanzo-beans": "chickpeas",
  "greek-yoghurt": "greek-yogurt",
  "dark-chocolate-chips": "chocolate-chips",
  "mini-chocolate-chips": "chocolate-chips",
  "semisweet-chocolate-chips": "chocolate-chips",
  "whey-protein": "whey-protein-powder",
  scallions: "scallion",
  onions: "onion",
  "bay-leaves": "bay-leaf",
  eggs: "egg",
  "chicken-thighs": "chicken-thigh",
  "frozen-mixed-berries": "mixed-berries",
  "sweet-potatoes": "sweet-potato",
  lemons: "lemon",
  limes: "lime",
  bananas: "banana",
  tomatoes: "tomato",
  apples: "apple",
  oranges: "orange",
  avocados: "avocado",
  carrots: "carrot",
  cucumbers: "cucumber",
  shallots: "shallot",
  "sharp-cheddar-cheese": "sharp-cheddar",
  "cheddar-cheese": "sharp-cheddar",
  tuna: "canned-tuna",
  "whole-milk": "milk",
  "skim-milk": "milk",
  // the shelf says "spinach", the bank says "baby spinach" 27 times: one bag
  spinach: "baby-spinach",
  "ground-cinnamon": "cinnamon",
  "unsweetened-cocoa-powder": "cocoa-powder",
};

/**
 * Per-food data for the foods that genuinely cross unit dimensions, plus the
 * unit each food should be READ in on a shopping list.
 * @type {Record<string, { unit: string, cup?: number, piece?: number, can?: number }>}
 */
const FOOD_UNITS = {
  "vanilla-extract": { unit: "tsp", cup: 208 },
  cinnamon: { unit: "tsp", cup: 125 },
  "red-pepper-flakes": { unit: "tsp", cup: 85 },
  "lemon-juice": { unit: "tbsp", cup: 244 },
  "almond-butter": { unit: "tbsp", cup: 256 },
  "whole-wheat-flour": { unit: "g", cup: 120 },
  "baking-soda": { unit: "tsp", cup: 220 },
  "canola-oil": { unit: "tbsp", cup: 218 },
  "unsweetened-soy-milk": { unit: "cup", cup: 243 },
  "brown-sugar": { unit: "g", cup: 220 },
  "pumpkin-seeds": { unit: "g", cup: 129 },
  dates: { unit: "g", cup: 147 },
  kale: { unit: "g", cup: 67 },
  "sunflower-seed-butter": { unit: "tbsp", cup: 256 },
  salsa: { unit: "g", cup: 259 },
  tahini: { unit: "tbsp", cup: 240 },
  "pumpkin-puree": { unit: "g", cup: 245, can: 425 },
  "pumpkin-pie-spice": { unit: "tsp", cup: 91 },
  pasta: { unit: "g" },
  "ground-nutmeg": { unit: "tsp", cup: 106 },
  "coconut-milk": { unit: "ml", cup: 226 },
  "slivered-almonds": { unit: "g", cup: 108 },
  "plain-low-fat-yogurt": { unit: "g", cup: 245 },
  "light-coconut-milk": { unit: "ml", cup: 240 },
  "ground-coriander": { unit: "tsp", cup: 80 },
  "everything-bagel-seasoning": { unit: "tbsp", cup: 130 },
  "curry-powder": { unit: "tsp", cup: 100 },
  cauliflower: { unit: "g", cup: 107, piece: 575 },
  "brown-lentils": { unit: "g", cup: 192 },
  // swap targets (swaps.js) land in grams, so each must read grams
  "sunflower-seeds": { unit: "g", cup: 140 },
  "frozen-spinach": { unit: "g", cup: 156, piece: 283 },
  "dried-porcini-mushrooms": { unit: "g", cup: 40 },
  // a fresh sprig is bought as its dried equivalent, about 1/4 tsp: one jar
  // covers both recipes instead of a fresh pack AND a jar
  thyme: { unit: "tsp", cup: 43, piece: 0.25 },
  // cross-dimension: these are the rows that were splitting
  broccoli: { unit: "g", cup: 91, piece: 600 },
  "baby-spinach": { unit: "g", cup: 30 },
  "rolled-oats": { unit: "g", cup: 90 },
  "all-purpose-flour": { unit: "g", cup: 125 },
  "cooked-brown-rice": { unit: "cup", cup: 195 },
  "brown-rice": { unit: "g", cup: 190 },
  "shelled-edamame": { unit: "g", cup: 155 },
  "greek-yogurt": { unit: "g", cup: 245 },
  "cottage-cheese": { unit: "g", cup: 226 },
  "cherry-tomatoes": { unit: "g", cup: 149 },
  parmesan: { unit: "g", cup: 100 },
  "whole-wheat-couscous": { unit: "g", cup: 173 },
  "feta-cheese": { unit: "g", cup: 150 },
  "kalamata-olives": { unit: "g", cup: 135 },
  "shredded-cheddar-cheese": { unit: "g", cup: 113 },
  "sharp-cheddar": { unit: "g", cup: 113 },
  "sliced-almonds": { unit: "cup", cup: 92 },
  "peanut-butter": { unit: "tbsp", cup: 258 },
  carrot: { unit: "each", piece: 61, cup: 128 },
  "sweet-potato": { unit: "each", piece: 130 },
  "red-cabbage": { unit: "each", piece: 900 },
  mushroom: { unit: "g", cup: 70 },
  "chicken-breast": { unit: "g", piece: 174 },
  "salmon-fillet": { unit: "g", piece: 170 },
  apricot: { unit: "each", piece: 35 },
  // a sandwich slice ≈ 34 g — without it, "5 slice" charged five whole loaves
  "whole-grain-bread": { unit: "slice", piece: 34 },
  "whey-protein-powder": { unit: "scoop", piece: 30 },
  // one knob ≈ 60 g (the retail purchase floor lives in prices.js
  // PER_LB_MIN_G, not here — this is the portion fact)
  "fresh-ginger": { unit: "tbsp", cup: 96, piece: 60 },
  // frozen berries ≈ 150 g/cup — without it the cups-vs-oz-bag conversion
  // failed and every berry row fell back to "one whole package, flagged"
  "mixed-berries": { unit: "cup", cup: 150 },
  blueberries: { unit: "g", cup: 148 },
  strawberries: { unit: "g", cup: 152 },
  raspberries: { unit: "g", cup: 123 },
  // canned goods read in CANS, because that is the thing on the shelf you put
  // in the trolley. "1.3 kg black beans" is a true number and a useless one.
  "black-beans": { unit: "can", cup: 172, can: 425 },
  chickpeas: { unit: "can", cup: 164, can: 425 },
  "kidney-beans": { unit: "can", cup: 177, can: 425 },
  "cannellini-beans": { unit: "can", cup: 179, can: 425 },
  "crushed-tomatoes": { unit: "can", cup: 244, can: 411 },
  "red-lentils": { unit: "g", cup: 192 },
  lentils: { unit: "g", cup: 192 },
  "dried-apricots": { unit: "g", cup: 130, piece: 8 },
  "fresh-mint": { unit: "cup", cup: 16 },
  "green-tea-bags": { unit: "each" },
  "red-wine": { unit: "ml" },
  "olive-oil": { unit: "tbsp", cup: 216 },
  "toasted-sesame-oil": { unit: "tbsp", cup: 218 },
  salt: { unit: "tsp", cup: 288 },
  "black-pepper": { unit: "tsp", cup: 110 },
  cayenne: { unit: "tsp", cup: 102 },
  paprika: { unit: "tsp", cup: 110 },
  "smoked-paprika": { unit: "tsp", cup: 110 },
  "ground-cumin": { unit: "tsp", cup: 96 },
  "cocoa-powder": { unit: "tbsp", cup: 86 },
  "sesame-seeds": { unit: "tbsp", cup: 144 },
  "ground-flaxseed": { unit: "g", cup: 112 },
  honey: { unit: "tbsp", cup: 336 },
  "maple-syrup": { unit: "tbsp", cup: 315 },
  sugar: { unit: "tbsp", cup: 200 },
  mayonnaise: { unit: "tbsp", cup: 232 },
  // cup weight so a "3 tbsp" row can read "≈ 1 × 10 oz" against a
  // weight-labelled bottle (P4: every row maps to a purchasable thing)
  "soy-sauce": { unit: "tbsp", cup: 255 },
  sriracha: { unit: "tbsp", cup: 260 },
  cornstarch: { unit: "tbsp", cup: 128 },
  "dijon-mustard": { unit: "tbsp", cup: 249 },
  "rice-vinegar": { unit: "tbsp", cup: 239 },
  "red-wine-vinegar": { unit: "tbsp", cup: 239 },
  "unsalted-butter": { unit: "tbsp", cup: 227 },
  "fresh-cilantro": { unit: "cup", cup: 16 },
  "fresh-parsley": { unit: "tbsp", cup: 60 },
  "bulgogi-marinade": { unit: "tbsp", cup: 288 },
  gochujang: { unit: "tbsp", cup: 336 },
  "mixed-vegetables": { unit: "g", cup: 91 },
  water: { unit: "cup", cup: 237 },
  milk: { unit: "cup", cup: 245 },
  "whole-milk": { unit: "cup", cup: 245 },
  "chicken-broth": { unit: "cup", cup: 240, can: 411 },
  "beef-broth": { unit: "cup", cup: 240 },
  "vegetable-broth": { unit: "cup", cup: 240 },
  "low-sodium-vegetable-broth": { unit: "cup", cup: 240 },
  "low-sodium-soy-sauce": { unit: "tbsp", cup: 255 },
  // "ginger" unqualified means the fresh knob in this bank (mapo tofu et al);
  // a separate key from fresh-ginger on purpose — aliasing them would re-key
  // the existing pins and catalogue rows written under "ginger"
  ginger: { unit: "tbsp", cup: 96, piece: 60 },
  "ground-ginger": { unit: "tsp", cup: 86 },
  turmeric: { unit: "tsp", cup: 150 },
  "dried-oregano": { unit: "tsp", cup: 48 },
  "dried-herbes-de-provence": { unit: "tsp", cup: 43 },
  "chili-powder": { unit: "tsp", cup: 128 },
  "baking-powder": { unit: "tsp", cup: 220 },
  "pine-nuts": { unit: "tbsp", cup: 135 },
  walnuts: { unit: "cup", cup: 117 },
  pecans: { unit: "cup", cup: 109 },
  almonds: { unit: "cup", cup: 143 },
  raisins: { unit: "cup", cup: 145 },
  "chocolate-chips": { unit: "cup", cup: 170 },
  "frozen-mango": { unit: "cup", cup: 165 },
  granola: { unit: "cup", cup: 122 },
  "chia-seeds": { unit: "tbsp", cup: 195 },
  mango: { unit: "cup", cup: 165, piece: 336 },
  "frozen-pineapple-chunks": { unit: "cup", cup: 165 },
  "fresh-basil": { unit: "cup", cup: 24 },
  "tomato-paste": { unit: "tbsp", cup: 262 },
  "garam-masala": { unit: "tsp", cup: 96 },
  capers: { unit: "tbsp", cup: 136 },
  "lemon-zest": { unit: "tsp", cup: 96 },
  "harissa-paste": { unit: "tbsp", cup: 256 },
  "fresh-dill": { unit: "tbsp", cup: 9 },
  "lime-juice": { unit: "tbsp", cup: 240 },
  "fermented-black-beans": { unit: "tbsp", cup: 160 },
  onion: { unit: "each", piece: 200 },
  "red-onion": { unit: "each", piece: 200, cup: 160 },
  egg: { unit: "each", piece: 50 }, // large egg, USDA — 150 g of eggs is 3, never a 60 ct carton
  tomato: { unit: "each", piece: 123 },
  cucumber: { unit: "each", piece: 300, cup: 119 },
  lemon: { unit: "each", piece: 100 },
  lime: { unit: "each", piece: 67 },
  orange: { unit: "each", piece: 150 },
  apple: { unit: "each", piece: 180 },
  banana: { unit: "each", piece: 118 }, // medium banana, USDA
  avocado: { unit: "each", piece: 150 },
  "bell-pepper": { unit: "each", piece: 180 },
  "green-bell-pepper": { unit: "each", piece: 180 },
  "red-bell-pepper": { unit: "each", piece: 180 },
  "bay-leaf": { unit: "each" },
  scallion: { unit: "each", piece: 15 },
  celery: { unit: "each", piece: 40, cup: 101 },
  zucchini: { unit: "each", piece: 200, cup: 124 },
  eggplant: { unit: "each", piece: 450 },
  "cauliflower-head": { unit: "each", piece: 600 },
  "fennel-bulb": { unit: "each", piece: 230, cup: 87 },
  shallot: { unit: "each", piece: 30 },
  "russet-potato": { unit: "each", piece: 300 },
  "scotch-bonnet-chili": { unit: "each", piece: 10 },
  "red-chili": { unit: "each", piece: 15 },
  garlic: { unit: "clove", piece: 5 },
  "chicken-thigh": { unit: "g", piece: 130 }, // boneless-skinless raw
  "white-bread": { unit: "slice", piece: 30 },
  "whole-wheat-bread": { unit: "slice", piece: 34 },
  "sourdough-bread": { unit: "slice", piece: 50 },
  "crusty-bread": { unit: "slice", piece: 50 },
  "crusty-whole-grain-bread": { unit: "slice", piece: 50 },
  "canned-tuna": { unit: "can", can: 142 },
  "frozen-mixed-vegetables": { unit: "g", piece: 340, cup: 91 }, // piece = one 12 oz bag
  "whole-wheat-pita": { unit: "each", piece: 60 },
};

/** Prep states written after a comma: "silken tofu, cubed" is silken tofu. */
const PREP_SUFFIX =
  /,\s*(chopped|cubed|diced|sliced|minced|trimmed|drained|rinsed|halved|quartered|shredded|grated|crushed|torn|peeled|thawed|cooked|beaten|melted|softened|to taste|optional)\b.*$/i;

/**
 * Slug a food name the way the shopping list always has.
 * @param {string} food
 * @returns {string}
 */
function slugify(food) {
  return (food ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * COOKED GRAIN IS BOUGHT DRY (P4, P5). A recipe row "brown rice, cooked,
 * 800 g" names what goes in the bowl; the store sells the dry bag, and
 * @type {Record<string, number>}
 */
const COOKED_YIELD = {
  rice: 0.36, // 1 cup dry (185 g) cooks to about 3 cups (520 g)
  quinoa: 0.36,
  farro: 0.4,
  barley: 0.33,
  bulgur: 0.36,
  couscous: 0.4,
  pasta: 0.44, // dry pasta a bit more than doubles
  spaghetti: 0.44,
  penne: 0.44,
  macaroni: 0.44,
  noodles: 0.44,
};
/** grams in a cup of cooked grain, for rows written in cups */
const COOKED_CUP_G = 190;

/**
 * What a recipe row has to BUY, when it names a cooked grain: the dry
 * amount. Every other row comes back unchanged (same object).
 * @param {{ food: string, qty: number, unit: string }} item
 * @returns {{ food: string, qty: number, unit: string }}
 */
export function dryPurchase(item) {
  const food = String(item?.food ?? "");
  if (!/,\s*cooked\b|^\s*cooked\s/i.test(food) || !(Number(item.qty) > 0)) return item;
  const key = canonicalFood(food.replace(/^\s*cooked\s+/i, ""));
  const last = key.split("-").pop() ?? "";
  const share = COOKED_YIELD[last];
  if (!share) return item;
  const u = canonicalUnit(item.unit);
  if (dimensionOf(u) === "mass") return { ...item, qty: item.qty * share };
  if (u === "cup") return { ...item, qty: item.qty * COOKED_CUP_G * share, unit: "g" };
  return item;
}

/**
 * The one key a food is known by: prep suffix stripped, then aliased. A name
 * the table has never seen passes through as its own slug, so a new recipe
 * @param {string} food
 * @returns {string}
 */
export function canonicalFood(food) {
  const stripped = (food ?? "").replace(/\s*\([^)]*\)/g, "").replace(PREP_SUFFIX, "");
  const key = slugify(stripped);
  return NAME_ALIASES[key] ?? key;
}

/**
 * Canonical spelling of a unit ("cups" and "cup" are one unit; "large" and
 * "whole" are both just one of the thing). Unknown units pass through
 * @param {string} unit
 * @returns {string}
 */
export function canonicalUnit(unit) {
  const u = (unit ?? "").toLowerCase().trim();
  return UNIT_ALIASES[u] ?? u;
}

/** Number words a person says into a phone, and the two pack words that ARE
 * numbers. "half" alone is 0.5 of whatever pack follows. */
const WORD_NUMBERS = /** @type {Record<string, number>} */ ({
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  half: 0.5,
  couple: 2,
});

/**
 * Pack words that mean the same amount whatever the food.
 * @type {Record<string, [number, string]>}
 */
const GENERIC_PACKS = {
  dozen: [12, "each"],
  "half-gallon": [0.5, "gal"],
};

/**
 * What ONE of the thing on the shelf measures, per food, per pack word: the
 * language David dictates ("3 tubs of greek yogurt", "5 cartons of broth",
 * @type {Record<string, Record<string, [number, string]>>}
 */
const PACK_SIZES = {
  "greek-yogurt": { tub: [907, "g"], container: [907, "g"] },
  "cottage-cheese": { tub: [454, "g"], container: [454, "g"] },
  milk: { jug: [1, "gal"], carton: [0.5, "gal"], bottle: [0.5, "gal"] },
  "whole-milk": { jug: [1, "gal"], carton: [0.5, "gal"], bottle: [0.5, "gal"] },
  "chicken-broth": { carton: [946, "ml"], box: [946, "ml"] },
  "vegetable-broth": { carton: [946, "ml"], box: [946, "ml"] },
  "beef-broth": { carton: [946, "ml"], box: [946, "ml"] },
  egg: { carton: [12, "each"] },
  banana: { bunch: [6, "each"] },
  garlic: { head: [10, "clove"], bulb: [10, "clove"] },
  "sharp-cheddar": { brick: [227, "g"], block: [227, "g"] },
  "shredded-cheddar-cheese": { bag: [227, "g"] },
  "unsalted-butter": { stick: [113, "g"] },
};

/**
 * Read a pantry row's quantity the way a person said it and return it as
 * "<number> <canonical unit>", the one shape the subtraction and the cook
 * @param {string} food
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeQty(food, raw) {
  const text = String(raw ?? "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\(.*?\)/g, " ")
    .replace(/half a |half an /g, "half ")
    .replace(/\bfl\s+oz\b/g, "floz")
    .trim();
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const first = /** @type {string} */ (tokens[0]);
  const frac = /^(\d+)\/(\d+)$/.exec(first);
  let n = frac
    ? Number(frac[1]) / Number(frac[2])
    : /^\d+(?:\.\d+)?$/.test(first)
      ? Number(first)
      : (WORD_NUMBERS[first] ?? NaN);
  if (!Number.isFinite(n) || n <= 0) return null;
  // "a half gallon", "half a dozen": a size word after the article multiplies
  let i = 1;
  if (tokens[i] === "half" && first !== "half") {
    n *= 0.5;
    i += 1;
  }
  if (tokens[i] === "a" || tokens[i] === "an") i += 1;
  const word = tokens[i] ? String(tokens[i]).replace(/\.$/, "") : "";
  const key = canonicalFood(food);
  const fmt = (/** @type {number} */ q, /** @type {string} */ u) =>
    `${Math.round(q * 100) / 100} ${u}`;
  if (!word || word === "of") {
    const own = FOOD_UNITS[key];
    if (own && (canonicalUnit(own.unit) === "each" || own.piece)) return fmt(n, "each");
    return null;
  }
  const unitWord = word === "floz" ? "fl oz" : word;
  // packs first, singular form so "tubs" and "boxes" both read: a "bunch" of
  // bananas is six of them, not the one "each" the generic alias would say
  const pack = unitWord
    .replace(/ies$/, "y")
    .replace(/(?:x|ch|sh|s)es$/, (m) => m.slice(0, -2))
    .replace(/s$/, "");
  const size = PACK_SIZES[key]?.[pack];
  if (size) return fmt(n * size[0], size[1]);
  const generic = GENERIC_PACKS[pack] ?? GENERIC_PACKS[unitWord];
  if (generic) return fmt(n * generic[0], generic[1]);
  const canon = canonicalUnit(unitWord);
  if (UNIT_BASE[canon]) return fmt(n, canon);
  return null;
}

/**
 * Which dimension a canonical unit measures, or null if we do not know it.
 * @param {string} unit
 * @returns {Dimension | null}
 */
/**
 * Convert a quantity between two units of the SAME dimension via the unit
 * table, independent of any food's preferred unit. Null when either unit is
 * @param {number} qty
 * @param {string} from
 * @param {string} to
 * @returns {number | null}
 */
export function convertUnit(qty, from, to) {
  const f = UNIT_BASE[/** @type {keyof typeof UNIT_BASE} */ (canonicalUnit(from))];
  const t = UNIT_BASE[/** @type {keyof typeof UNIT_BASE} */ (canonicalUnit(to))];
  if (!f || !t || f.dim !== t.dim) return null;
  return (qty * f.per) / t.per;
}

/**
 * @param {string} unit
 * @returns {Dimension | null}
 */
export function dimensionOf(unit) {
  const base = UNIT_BASE[canonicalUnit(unit)];
  return base ? /** @type {Dimension} */ (base.dim) : null;
}

/**
 * Convert a quantity into a food's own preferred unit, so every recipe's
 * contribution can be summed on one row and read in a sane unit.
 * @param {number} qty
 * @param {string} unit
 * @param {string} key canonical food key
 * @returns {{ qty: number, unit: string } | null}
 */
export function toPreferred(qty, unit, key) {
  const from = canonicalUnit(unit);
  const food = FOOD_UNITS[key];
  if (!food) return null;
  const to = canonicalUnit(food.unit);
  if (from === to) return { qty, unit: to };

  const fromBase = UNIT_BASE[from];
  const toBase = UNIT_BASE[to];
  if (!fromBase || !toBase) return null;

  // same dimension: pure arithmetic, no food knowledge needed. This is what
  // fixes tsp/tbsp/cup and each/whole/large without any table entry.
  if (fromBase.dim === toBase.dim) {
    return { qty: (qty * fromBase.per) / toBase.per, unit: to };
  }

  // crossing dimensions needs this food's weight. Everything routes through
  // grams: get there from the source unit, then out to the target unit.
  const grams = toGrams(qty, from, key);
  if (grams == null) return null;
  if (toBase.dim === "mass") return { qty: grams / toBase.per, unit: to };
  if (toBase.dim === "volume" && food.cup) {
    return { qty: (grams / food.cup) * (TSP_PER_CUP / toBase.per), unit: to };
  }
  if (toBase.dim === "count") {
    const per = to === "can" ? food.can : food.piece;
    if (per) return { qty: grams / per, unit: to };
  }
  return null;
}

/**
 * Weight in grams of a quantity of a known food, or null when unknowable.
 * @param {number} qty
 * @param {string} unit
 * @param {string} key canonical food key
 * @returns {number | null}
 */
export function toGrams(qty, unit, key) {
  const u = canonicalUnit(unit);
  const base = UNIT_BASE[u];
  if (!base) return null;
  if (base.dim === "mass") return qty * base.per;
  const food = FOOD_UNITS[key];
  if (!food) return null;
  if (base.dim === "volume") {
    if (!food.cup) return null;
    return ((qty * base.per) / TSP_PER_CUP) * food.cup;
  }
  // count
  const per = u === "can" ? food.can : food.piece;
  return per ? qty * per : null;
}

/**
 * The merge identity of a recipe ingredient: the key a shopping row is
 * summed under. Foods in the table collapse to one row; foods outside it
 * @param {string} food
 * @param {string} unit
 * @returns {{ id: string, key: string, qty: (q: number) => { qty: number, unit: string } | null }}
 */
export function mergeIdentity(food, unit) {
  const key = canonicalFood(food);
  const known = FOOD_UNITS[key];
  return {
    key,
    id: known ? key : `${key}-${slugify(canonicalUnit(unit))}`,
    qty: (q) => (known ? toPreferred(q, unit, key) : null),
  };
}

/** Store aisles, in the order a US grocery store actually walks. */
export const AISLES = [
  "produce",
  "meat",
  "seafood",
  "dairy",
  "frozen",
  "bakery",
  "grains",
  "canned",
  "condiments",
  "spices",
  "baking",
  "snacks",
  "beverages",
  "household",
  "other",
];

/**
 * Aisle for a food. Keyword-matched like the old SECTIONS list it replaces,
 * but wider and ordered so the first match is the most specific one.
 * @type {[string, RegExp][]}
 */
const AISLE_RULES = [
  ["frozen", /\bfrozen\b/],
  ["canned", /\b(broth|stock)s?\b/],
  [
    "spices",
    /\bground (ginger|cinnamon|cumin|coriander|turmeric|nutmeg|clove|allspice|cardamom|mustard)s?\b/,
  ],
  [
    "spices",
    /\b(cayenne|paprika|peppercorns?|black pepper|white pepper|red pepper flakes|crushed red pepper|pepper flakes|chill?i powder|curry powder)\b/,
  ],
  [
    "condiments",
    /\b(almond|peanut|cashew|sunflower|hazelnut|pistachio|nut|seed|sesame|soy) butters?\b/,
  ],
  ["canned", /\bbutter beans?\b/],
  ["baking", /\bchocolate chips?\b/],
  ["snacks", /\b(crackers?|crisps?|chips?|pretzels?|popcorn)\b/],
  ["seafood", /\b(salmon|tuna|cod|tilapia|shrimps?|prawns?|scallops?|fish|seafood|anchov)\b/],
  ["meat", /\b(beef|chicken|pork|lamb|turkey|thighs?|breasts?|steaks?|mince|bacon|sausages?)\b/],
  [
    "dairy",
    /\b(milk|kefir|yogurt|yoghurt|cheeses?|butter|creams?|cottage|parmesan|feta|brie|halloumi|eggs?)\b/,
  ],
  ["bakery", /\b(breads?|sourdough|pitas?|tortillas?|buns?|bagels?|naan|rolls?)\b/],
  ["canned", /\b(crushed|diced|canned|stewed)[- ]tomatoes\b|\btomato paste\b/],
  // BEFORE produce, whose `herb` now matches the plural `herbs`. Dried herbs
  // are a jar on the spice rack; the fresh ones below are the produce table.
  [
    "spices",
    /\bdried (?:[a-z]+ )?(?:herbs?|herbes|oregano|basil|thyme|rosemary|parsley|mint|dill|sage|tarragon|chives?|bay)\b/,
  ],
  [
    "produce",
    /\b(?:onion|garlic|tomato|cucumber|cabbage|spinach|broccoli|cauliflower|mushroom|lemon|lime|ginger|avocado|[a-z]*berr(?:y|ies)|cherr(?:y|ies)|potato|shallot|herb|parsley|cilantro|basil|mint|scallion|lettuce|arugula|kale|carrot|celery|pepper|apple|banana|mango|kiwi|pear|fruit|greens|zucchini|eggplant|fennel|asparagus|edamame|sprouts|green bean|snap peas|vegetable)(?:e?s)?\b/,
  ],
  [
    "canned",
    // legumes in a tin. NOT plain "beans": produce above already claimed the
    // fresh ones, and a bag of green beans is not a canned good
    /\b(?:can|canned|crushed tomatoes|tomato paste|coconut milk|broth|stock|black bean|kidney bean|cannellini|pinto|butter bean|baked bean|refried|chickpea|garbanzo|lentil)(?:e?s)?\b/,
  ],
  [
    // cooking oils shelve with the vinegars and dressings in a US store
    "condiments",
    /\b(?:oil|sauce|soy|vinegar|mustard|sriracha|mayo|dressing|salsa|harissa|marinade|tahini|miso|mirin|doubanjiang|gochujang|pesto)(?:e?s)?\b/,
  ],
  [
    "spices",
    /\b(?:cayenne|paprika|salt|peppercorn|black pepper|cumin|coriander|spice|saffron|oregano|thyme|turmeric|cinnamon|chili|curry|bay leaf|flake)(?:e?s)?\b/,
  ],
  ["baking", /\b(?:flour|sugar|baking|yeast|cocoa|vanilla|cornstarch|honey|maple syrup)(?:e?s)?\b/],
  [
    "grains",
    /\b(?:rice|oats|pasta|noodle|quinoa|couscous|farro|bulgur|barley|tortilla|rigatoni|spaghetti|penne|macaroni|linguine|fettuccine|orzo)(?:e?s)?\b/,
  ],
  [
    "snacks",
    /\b(?:nut|almond|walnut|pecan|cashew|peanut|seed|flaxseed|chia|hemp heart|granola|bar|chip|cracker|apricot|raisin|date)(?:e?s)?\b/,
  ],
  ["beverages", /\b(?:coffee|tea|juice|water|wine|beer|soda)(?:e?s)?\b/],
  ["household", /\b(?:foil|wrap|bag|towel|soap|detergent)(?:e?s)?\b/],
];

/**
 * Which aisle a food belongs to. Takes the raw food name (not the key) so a
 * name outside the alias table still classifies on its own words.
 * @param {string} food
 * @returns {string}
 */
export function aisleOf(food) {
  const f = (food ?? "").toLowerCase();
  for (const [aisle, re] of AISLE_RULES) if (re.test(f)) return aisle;
  return "other";
}

/** Foods the table knows, for the drift-guard test. @returns {string[]} */
export function knownFoods() {
  return Object.keys(FOOD_UNITS);
}
