
/**
 * @typedef {{ days: Record<string, any>[] }} Daily
 */

/**
 * Patch (or create) one day's check-in row. Pure.
 * @param {Daily} daily
 * @param {string} date
 * @param {Record<string, any>} patch
 * @returns {Daily}
 */
export function upsertDay(daily, date, patch) {
  const days = daily.days ?? [];
  const existing = days.find((d) => d.date === date);
  return {
    ...daily,
    days: existing
      ? days.map((d) => (d.date === date ? { ...d, ...patch } : d))
      : [...days, { date, ...patch }],
  };
}

/**
 * @typedef {{
 *   sex: "m" | "f",
 *   age: number,
 *   heightFt: number,
 *   heightIn: number,
 *   weightLb: number,
 *   activity: 1 | 2 | 3 | 4 | 5,
 *   goal: "loss" | "maintain" | "gain",
 *   goalWeightLb?: number
 * }} Questionnaire
 */

/**
 * The optional survey-v2 answers (sections 2 and 3). All progressive: every
 * field has a safe default, so a profile that stops after section 1 still
 * @typedef {{
 *   diet?: "omnivore" | "pescatarian" | "vegetarian" | "vegan",
 *   allergens?: string[],
 *   allergensFreeText?: string,
 *   skipBreakfast?: boolean,
 *   smoothie?: boolean,
 *   snackAppetite?: "grazer" | "meals",
 *   maxWeeknightMinutes?: number,
 *   dislikeIngredients?: string[],
 *   cuisinePrefs?: { loved: string[], avoided: string[] },
 *   maxDifficulty?: 1 | 2 | 3,
 *   equipment?: string[],
 *   breakfastStyle?: "sweet" | "savory" | "grab-and-go" | "surprise",
 *   budget?: "tight" | "normal" | "loose",
 *   stores?: string[],
 *   shopsPerWeek?: number,
 *   tiredOf?: string[],
 *   state?: string,
 *   leftoverTolerance?: "none" | "some" | "lots",
 *   packsLunch?: boolean,
 *   lunchMicrowave?: boolean,
 *   mealsOutPerWeek?: number
 * }} SurveyPrefs
 */

/**
 * Allergen preset id -> the ingredient-name substrings it expands to, appended
 * to targets.avoidIngredients (survey-v2 Q10). Shared by the profile gate and
 * @type {Record<string, string[]>}
 */
export const ALLERGEN_TERMS = {
  nuts: [
    "almond",
    "walnut",
    "cashew",
    "pecan",
    "pistachio",
    "hazelnut",
    "macadamia",
    "nut butter",
    "pine nut",
    "brazil nut",
    "pesto",
    "marzipan",
    "praline",
    "nutella",
    "mixed nut",
    "trail mix",
  ],
  peanuts: [
    "peanut",
    "nut butter",
    "groundnut",
    "arachis",
    "pb2",
    "pb&j",
    "satay",
    "monkey nut",
    "goober",
    "beer nut",
    "mixed nut",
    "trail mix",
    "kung pao",
    "roux",
    "curry cube",
    "curry block",
    "curry sauce mix",
    "golden curry",
    "vermont curry",
    "java curry",
    "curry sauce block",
    "curry sauce cube",
    "curry brick",
    "curry mix",
    "japanese curry",
    "house curry",
    "kokumaro",
    "japanese style curry",
    "curry flake",
    "instant curry",
    "glico",
    "house foods",
    "s&b curry",
  ],
  gluten: [
    "wheat",
    "pasta",
    "bread",
    "couscous",
    "farro",
    "orzo",
    "pita",
    "flour",
    "noodle",
    "barley",
    "bulgur",
    "soy sauce",
    "panko",
    "seitan",
    "cracker",
    "gnocchi",
    "semolina",
    "spelt",
    "rye",
    "malt",
    "tortilla",
    "crouton",
    "roux",
    "curry cube",
    "curry block",
    "curry sauce mix",
    "golden curry",
    "vermont curry",
    "java curry",
    "curry sauce block",
    "curry sauce cube",
    "curry brick",
    "curry mix",
    "japanese curry",
    "house curry",
    "kokumaro",
    "japanese style curry",
    "curry flake",
    "instant curry",
    "glico",
    "house foods",
    "s&b curry",
    "kare roux",
  ],
  dairy: [
    "milk",
    "curry roux",
    "roux",
    "curry cube",
    "curry block",
    "curry sauce mix",
    "golden curry",
    "vermont curry",
    "java curry",
    "curry sauce block",
    "curry sauce cube",
    "curry brick",
    "curry mix",
    "japanese curry",
    "house curry",
    "kokumaro",
    "japanese style curry",
    "curry flake",
    "instant curry",
    "glico",
    "house foods",
    "s&b curry",
    "kare roux",
    "yogurt",
    "cheese",
    "whey",
    "butter",
    "cream",
    "feta",
    "halloumi",
    "cottage",
    "parmesan",
    "kefir",
    "ghee",
    "mozzarella",
    "cheddar",
    "ricotta",
    "queso",
    "paneer",
    "gruyere",
    "pecorino",
    "provolone",
    "mascarpone",
    "burrata",
    "brie",
    "gouda",
    "cotija",
    "monterey jack",
    "pepper jack",
    "labneh",
    "pesto",
    "alfredo",
    "tzatziki",
    "raita",
    "custard",
    // semisweet chips are made with milkfat (pensieve, 10/19)
    "chocolate chip",
  ],
  eggs: ["egg", "mayonnaise", "mayo", "aioli", "meringue"],
  soy: [
    "soy",
    "tofu",
    "tempeh",
    "edamame",
    "miso",
    "tamari",
    "tvp",
    "textured vegetable",
    "chocolate chip",
    "curry roux",
    "curry cube",
    "curry block",
    "curry sauce mix",
    "golden curry",
    "vermont curry",
    "java curry",
    "curry sauce block",
    "curry sauce cube",
    "curry brick",
    "curry mix",
    "japanese curry",
    "house curry",
    "kokumaro",
    "japanese style curry",
    "curry flake",
    "instant curry",
    "glico",
    "house foods",
    "s&b curry",
    "kare roux",
  ],
  shellfish: [
    "shrimp",
    "prawn",
    "crab",
    "lobster",
    "scallop",
    "clam",
    "mussel",
    "oyster",
    "squid",
    "calamari",
    "octopus",
  ],
  fish: [
    "salmon",
    "tuna",
    "cod",
    "anchovy",
    "sardine",
    "mackerel",
    "tilapia",
    "halibut",
    "trout",
    "fish sauce",
    "dashi",
    "worcestershire",
    "bonito",
    "fish",
  ],
  // hummus and everything bagel seasoning passed (pensieve, 10/19)
  sesame: ["sesame", "tahini", "hummus", "everything bagel"],
};

/**
 * CHECK THE LABEL (shrike audit 10/25, S-H3 and S-L2): packaged foods whose
 * allergen status is the brand's, not the food's. Chocolate chips, granola and
 * @type {Record<string, string[]>}
 */
export const CHECK_LABEL_TERMS = {
  peanut: [
    "chocolate",
    "granola",
    "muesli",
    "nougat",
    "mole sauce",
    "mole poblano",
    "mole paste",
    "protein bar",
    "energy bar",
    "cereal",
    "cookie",
  ],
};

/** Every cheese-like dairy term: what a typed "cheese" means. */
const CHEESE_TERMS = [
  "cheese",
  "feta",
  "halloumi",
  "cottage",
  "parmesan",
  "mozzarella",
  "cheddar",
  "ricotta",
  "queso",
  "paneer",
  "gruyere",
  "pecorino",
  "provolone",
  "mascarpone",
  "burrata",
  "brie",
  "gouda",
  "cotija",
  "monterey jack",
  "pepper jack",
  "labneh",
  "pesto",
  "alfredo",
];

/**
 * A TYPED WORD THAT NAMES A FAMILY MEANS THE FAMILY (Mise 2.0, I-02 / A-09:
 * a guest who typed "cheese" was served cheddar and parmesan, because the
 * @type {Record<string, string[]>}
 */
const TYPED_FAMILIES = {
  cheese: ["cheese"],
  dairy: ["dairy"],
  lactose: ["dairy"],
  milk: ["dairy"],
  casein: ["dairy"],
  nut: ["nuts", "peanuts"],
  "tree nut": ["nuts"],
  peanut: ["peanuts"],
  groundnut: ["peanuts"],
  "pb&j": ["peanuts"],
  satay: ["peanuts"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  celiac: ["gluten"],
  coeliac: ["gluten"],
  egg: ["eggs"],
  soy: ["soy"],
  soya: ["soy"],
  shellfish: ["shellfish"],
  seafood: ["shellfish", "fish"],
  fish: ["fish"],
  sesame: ["sesame"],
};

/**
 * Words people wrap around the food they mean ("peanut allergy", "allergic to
 * peanuts", "no nuts please", "dairy-free", "lactose intolerant", "Peanuts
 */
const ALLERGY_WRAPPERS = new RegExp(
  "\\b(?:" +
    [
      "i'?m",
      "i am",
      "i have",
      "has",
      "have",
      "an?",
      "all",
      "any",
      "very",
      "severe(?:ly)?",
      "mild(?:ly)?",
      "deathly",
      "life threatening",
      "anaphyla(?:xis|ctic)",
      "allerg(?:y|ies|ic)(?: to)?",
      "intoleran(?:t|ce|ces)(?: to)?",
      "sensitiv(?:e|ity|ities)(?: to)?",
      "disease",
      "please",
      "thanks?",
      "avoid(?:s|ing)?",
      "(?:can'?t|cannot|don'?t|do not) (?:eat|have)",
      "nothing with",
      "without",
      "no",
      "non",
      "free",
    ].join("|") +
    ")\\b",
  "g",
);

/**
 * The food inside one typed phrase: wrapper words and punctuation stripped,
 * a parenthetical read as a phrase of its own ("wheat allergy (celiac)").
 * @param {string} term lowercase, trimmed
 * @returns {string[]} the cores, each different from `term`; empty when the
 *   phrase is already bare or is only wrapper words
 */
function typedCores(term) {
  const inner = [...term.matchAll(/\(([^)]*)\)?/g)].map((m) => m[1] ?? "");
  return [
    ...new Set(
      [term.replace(/\([^)]*\)?/g, " "), ...inner]
        .map((p) =>
          p
            .replace(/[^a-z0-9&'_ ]+/g, " ")
            .replace(ALLERGY_WRAPPERS, " ")
            .replace(/'/g, "")
            .replace(/\s+/g, " ")
            .trim(),
        )
        // two letters is no food; the typed phrase stays as its own term
        .filter((c) => c.length > 2 && c !== term),
    ),
  ];
}

/** Every term an allergen family carries. @type {Set<string> | null} */
let FAMILY_TERMS = null;
/** @param {string} term @returns {boolean} */
function familyTerm(term) {
  FAMILY_TERMS ??= new Set([...Object.values(ALLERGEN_TERMS).flat(), ...CHEESE_TERMS]);
  return FAMILY_TERMS.has(term);
}

/**
 * The terms one typed avoid word stands for: itself, plus its family when it
 * names one ("cheeses", "Tree nuts", "eggs" all count), and each food of a
 * @param {string} word
 * @returns {string[]}
 */
export function typedAvoidTerms(word) {
  const term = String(word ?? "").toLowerCase().trim();
  if (!term) return [];
  const split = familyTerm(term)
    ? [term]
    : term
        .split(/\s+(?:and|or)\s+|\s*[&/;+]\s*/)
        .map((x) => x.trim())
        .filter(Boolean);
  if (split.length > 1)
    return [...new Set([term, ...split.filter((x) => x.length > 2).flatMap(typedAvoidTerms)])];
  const famOf = (/** @type {string} */ k) =>
    Object.hasOwn(TYPED_FAMILIES, k) ? TYPED_FAMILIES[k] : undefined;
  const familyOf = (/** @type {string} */ t) =>
    famOf(t) ?? famOf(t.replace(/(es|s)$/, "")) ?? famOf(t.replace(/s$/, ""));
  const fam = familyOf(term);
  if (!fam) {
    // a term a family already carries stays itself ("pine nut" is not the
    // whole nut family), so a list widened on read widens to the same list
    if (familyTerm(term)) return [term];
    // a phrase around a food: the food counts too, run through this same
    // function so "allergic to peanuts and shellfish" brings both families
    const cores = typedCores(term);
    const words = term.replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
    const carried = (/** @type {string} */ w) =>
      familyTerm(w) || familyTerm(w.replace(/(es|s)$/, "")) || familyTerm(w.replace(/s$/, ""));
    const allergenWord = (/** @type {string} */ w) => Boolean(familyOf(w)) || carried(w);
    const pairs = words.slice(1).map((w, i) => `${words[i]} ${w}`);
    const named = [
      ...words.filter((w, i) => familyOf(w) || (carried(w) && !(i > 0 && allergenWord(words[i - 1] ?? "")))),
      ...pairs.filter((w) => familyOf(w) || carried(w)),
    ].filter((w) => w !== term);
    return [...new Set([term, ...cores.flatMap(typedAvoidTerms), ...named.flatMap(typedAvoidTerms)])];
  }
  const out = new Set([term]);
  for (const id of fam) {
    for (const t of id === "cheese" ? CHEESE_TERMS : (ALLERGEN_TERMS[id] ?? [])) out.add(t);
  }
  return [...out];
}

/**
 * Expand chosen allergen preset ids plus a free-text "anything else" string
 * into a deduped avoidIngredients term list (survey-v2 Q10). Free-text terms
 * @param {string[]} [allergens] preset ids
 * @param {string} [freeText] comma-separated extra terms
 * @returns {string[]}
 */
export function avoidTermsFromAllergens(allergens, freeText) {
  const out = new Set();
  for (const id of allergens ?? []) {
    for (const term of ALLERGEN_TERMS[id] ?? []) out.add(term);
  }
  for (const t of (freeText ?? "").split(",")) {
    for (const term of typedAvoidTerms(t)) out.add(term);
  }
  return [...out];
}

/** Standard TDEE activity multipliers, sedentary through very active. */
const ACTIVITY_MULT = [1.2, 1.375, 1.55, 1.725, 1.9];

/**
 * P3's soft targets sanity gate (fix list 7.12, David's ruling 2026-08-18):
 * a stated calorie target is never taken on faith. Maintenance is computed
 * @param {Record<string, any> | null | undefined} targets
 * @returns {{ verdict: "unchecked" | "inside" | "outside" | "outside-with-reason", maintenance?: number, low?: number, high?: number, reason?: string }}
 */
export function targetsSanity(targets) {
  const b = targets?.body;
  const stated = targets?.macros?.calories;
  if (!b || !stated || !(b.weightLb > 0) || !(b.heightIn > 0) || !(b.age > 0)) {
    return { verdict: "unchecked" };
  }
  const kg = b.weightLb * 0.45359237;
  const cm = b.heightIn * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * b.age + (b.sex === "m" ? 5 : -161);
  const maintenance = Math.round(bmr * (ACTIVITY_MULT[(b.activity ?? 3) - 1] ?? 1.55));
  const low = Math.round(maintenance * 0.75);
  const high = Math.round(maintenance * 1.4);
  if (stated >= low && stated <= high) return { verdict: "inside", maintenance, low, high };
  const reason = typeof targets?.targetReason === "string" ? targets.targetReason.trim() : "";
  return {
    verdict: reason ? "outside-with-reason" : "outside",
    maintenance,
    low,
    high,
    ...(reason ? { reason } : {}),
  };
}

/**
 * The macro floors the week generator actually ENFORCES for a profile.
 * @param {Record<string, any> | null | undefined} macros a targets.macros block
 * @returns {{ calories: number, protein: number }}
 */
export function enforcedFloors(macros) {
  const calories = Number(macros?.calories) || 0;
  const protein = Number(macros?.protein) || 0;
  const written = (/** @type {any} */ v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    calories: written(macros?.caloriesFloor) ?? Math.max(1200, calories - 200),
    protein: written(macros?.proteinFloor) ?? Math.max(0, protein),
  };
}

/** The generator's slack above the calorie target. See `enforcedCeilings`. */
export const CALORIE_CEILING_RATIO = 1.05;

/**
 * The generator's own slack allowance above target. 5% of the calorie target
 * unless a profile writes `macros.caloriesCeiling` down.
 * @param {Record<string, any> | null | undefined} macros a targets.macros block
 * @returns {{ calories: number, protein: number | null }}
 */
export function enforcedCeilings(macros) {
  const calories = Number(macros?.calories) || 0;
  const written = (/** @type {any} */ v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    calories: written(macros?.caloriesCeiling) ?? calories * CALORIE_CEILING_RATIO,
    protein: written(macros?.proteinCeiling),
  };
}

/**
 * A complete fitness/targets.json from the add-profile questionnaire, so a
 * new household member gets working macro targets without a single hand-set
 * @param {Questionnaire} q
 * @param {string} [todayIso] stamps phaseSince when provided
 * @param {SurveyPrefs} [prefs] optional survey-v2 answers
 * @returns {Record<string, any>}
 */
export function targetsFromQuestionnaire(q, todayIso, prefs = {}) {
  const kg = q.weightLb * 0.45359237;
  const cm = (q.heightFt * 12 + q.heightIn) * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * q.age + (q.sex === "m" ? 5 : -161);
  const tdee = bmr * (ACTIVITY_MULT[q.activity - 1] ?? 1.2);
  const delta = q.goal === "loss" ? -500 : q.goal === "gain" ? 300 : 0;
  const calories = Math.max(1200, Math.round((tdee + delta) / 50) * 50);
  const referenceWeightLb =
    q.goal === "loss" && q.goalWeightLb && q.goalWeightLb > 0 && q.goalWeightLb < q.weightLb
      ? q.goalWeightLb
      : q.weightLb;
  const protein = Math.round(referenceWeightLb * (q.goal === "gain" ? 1.0 : 0.9));
  // heavy bodyweights at a loss deficit can push protein+fat past the
  // calorie budget — carbs must never go negative, so fat yields first
  const proteinKcal = protein * 4;
  const fat = Math.max(
    20,
    Math.min(Math.round((calories * 0.3) / 9), Math.floor((calories - proteinKcal) / 9)),
  );
  const carbs = Math.max(0, Math.round((calories - proteinKcal - fat * 9) / 4));
  const phase = q.goal === "loss" ? "loss" : q.goal === "gain" ? "gain" : "recomp";
  // one derivation, shared with the generator's fallback, so the number the
  // survey WRITES and the number generation ENFORCES can never drift apart
  const floors = enforcedFloors({ calories, protein });

  // Meal slots (survey-v2 Q11): base three, drop breakfast if skipped, add
  // smoothie when wanted AND a blender is on hand (Q16 special case — a
  // smoothie slot with no blender is a slot the profile can never cook).
  const hasBlender = !prefs.equipment || prefs.equipment.includes("blender");
  const wantSmoothie = prefs.smoothie ?? phase === "gain";
  const mealSlots = ["breakfast", "lunch", "dinner"]
    .filter((s) => !(s === "breakfast" && prefs.skipBreakfast))
    .concat(wantSmoothie && hasBlender ? ["smoothie"] : []);

  const avoidIngredients = avoidTermsFromAllergens(prefs.allergens, prefs.allergensFreeText);
  const cuisineLoved = prefs.cuisinePrefs?.loved ?? [];
  const cuisineAvoided = prefs.cuisinePrefs?.avoided ?? [];

  return {
    macros: {
      calories,
      caloriesFloor: floors.calories,
      protein,
      proteinFloor: floors.protein,
      fat,
      carbs,
      waterLiters: q.sex === "m" ? 3.5 : 2.7,
    },
    adjustmentRule:
      "Weigh most mornings; judge the 7-day average, not the day. Adjust calories by 150-200 only after two flat weeks.",
    phase,
    ...(todayIso ? { phaseSince: todayIso } : {}),
    // kept so the number that set the protein floor is visible and editable
    // later, rather than being a one-time input nobody can find again
    ...(q.goalWeightLb ? { goalWeightLb: q.goalWeightLb } : {}),
    // survey-v2 answers, each omitted when it equals its safe default so the
    // file stays lean and "absent = default" holds (SCHEMAS.md).
    ...(prefs.diet && prefs.diet !== "omnivore" ? { diet: prefs.diet } : {}),
    ...(prefs.allergens?.length ? { allergens: prefs.allergens } : {}),
    ...(avoidIngredients.length ? { avoidIngredients } : {}),
    ...(prefs.snackAppetite === "meals" ? { snackAppetite: "meals" } : {}),
    ...(prefs.maxWeeknightMinutes ? { maxWeeknightMinutes: prefs.maxWeeknightMinutes } : {}),
    ...(prefs.dislikeIngredients?.length ? { dislikeIngredients: prefs.dislikeIngredients } : {}),
    ...(cuisineLoved.length || cuisineAvoided.length
      ? { cuisinePrefs: { loved: cuisineLoved, avoided: cuisineAvoided } }
      : {}),
    ...(prefs.maxDifficulty && prefs.maxDifficulty < 3
      ? { maxDifficulty: prefs.maxDifficulty }
      : {}),
    ...(prefs.equipment ? { equipment: prefs.equipment } : {}),
    ...(prefs.breakfastStyle && prefs.breakfastStyle !== "surprise"
      ? { breakfastStyle: prefs.breakfastStyle }
      : {}),
    ...(prefs.budget && prefs.budget !== "normal" ? { budget: prefs.budget } : {}),
    ...(prefs.stores?.length ? { stores: prefs.stores } : {}),
    ...(prefs.shopsPerWeek && prefs.shopsPerWeek > 1 ? { shopsPerWeek: prefs.shopsPerWeek } : {}),
    // "eaten too much of lately": soft variety penalty in weekbuilder.
    ...(prefs.tiredOf?.length ? { tiredOf: prefs.tiredOf } : {}),
    // where they buy groceries: drives the List trip's grocery sales tax.
    ...(prefs.state ? { region: { country: "USA", state: prefs.state } } : {}),
    // captured for the generator's leftover scheduling and the chat onboarder,
    // absent = the safe default (some leftovers OK).
    ...(prefs.leftoverTolerance && prefs.leftoverTolerance !== "some"
      ? { leftoverTolerance: prefs.leftoverTolerance }
      : {}),
    ...(prefs.packsLunch ? { packsLunch: true } : {}),
    ...(prefs.packsLunch && prefs.lunchMicrowave ? { lunchMicrowave: true } : {}),
    // typical restaurant/free meals a week: read by the assistant and the
    // planner's OUT-slot expectations, absent = rarely (0)
    ...(prefs.mealsOutPerWeek ? { mealsOutPerWeek: prefs.mealsOutPerWeek } : {}),
    mealSlots,
    tracks:
      phase === "gain"
        ? ["sleep", "weight", "pushups", "water", "supplements", "dailyDozen"]
        : ["sleep", "weight", "waist", "water", "dailyDozen"],
    dailyDozen: {
      beans: 3,
      berries: 1,
      otherFruit: 3,
      cruciferousVeg: 1,
      greens: 2,
      otherVeg: 2,
      flaxseed: 1,
      nuts: 1,
      spicesHerbs: 1,
      wholeGrains: 3,
      // beverages retired 2026-08-18: hydration is tracks:"water", and the
      // bank cannot satisfy a beverages serving target (see SCHEMAS.md)
    },
    sleepHoursTarget: 8,
    priorityStack: ["Sleep", "Protein", "Water", "Everything else"],
    nonNegotiables: [],
    supplementPlan: [],
  };
}

/** Answers the survey owns. Absent in a fresh answer = its default, so removed. */
export const SURVEY_OWNED = [
  "phase",
  "goalWeightLb",
  "diet",
  "allergens",
  "avoidIngredients",
  "snackAppetite",
  "maxWeeknightMinutes",
  "dislikeIngredients",
  "cuisinePrefs",
  "maxDifficulty",
  "equipment",
  "breakfastStyle",
  "budget",
  "stores",
  "shopsPerWeek",
  "tiredOf",
  "region",
  "leftoverTolerance",
  "packsLunch",
  "lunchMicrowave",
  "mealsOutPerWeek",
];

/** Body numbers the survey owns inside `body`; other body keys are kept. */
const BODY_OWNED = ["sex", "age", "heightIn", "weightLb", "activity", "goalWeightLb"];

/**
 * A stated calorie target outside this band, against Mise's own
 * recommendation, needs a typed reason (P3: "an override outside the
 * @param {number} stated
 * @param {number} recommended
 */
export function outsideSafeBand(stated, recommended) {
  if (!(recommended > 0) || !(stated > 0)) return false;
  return stated < recommended * 0.75 || stated > recommended * 1.4;
}

/**
 * Merge a fresh survey result into the existing targets file.
 * @param {Record<string, any>} existing the file as it is
 * @param {Record<string, any>} fresh targetsFromQuestionnaire's output
 * @param {{ calories: number, protein: number, reason?: string, todayIso: string,
 *   body?: Record<string, any>, goalDate?: string }} stated the numbers the person
 *   keeps (pre-filled from the file), an override reason, today, the body numbers
 * @returns {Record<string, any>}
 */
export function mergeProfileAnswers(existing, fresh, stated) {
  /** @type {Record<string, any>} */
  const out = { ...(existing ?? {}) };
  for (const k of SURVEY_OWNED) {
    if (fresh[k] === undefined) delete out[k];
    else out[k] = fresh[k];
  }
  // the person's own stated numbers win; floors and the rest of macros stay
  out.macros = {
    ...(existing?.macros ?? {}),
    calories: Math.round(stated.calories),
    protein: Math.round(stated.protein),
  };
  if (existing?.phase !== fresh.phase) out.phaseSince = stated.todayIso;
  // the survey's other defaults fill only what is missing
  for (const k of Object.keys(fresh)) {
    if (k === "macros" || k === "phaseSince" || SURVEY_OWNED.includes(k)) continue;
    if (out[k] === undefined) out[k] = fresh[k];
  }
  if (stated.body) {
    const body = { ...(existing?.body ?? {}) };
    for (const k of BODY_OWNED) if (stated.body[k] !== undefined) body[k] = stated.body[k];
    out.body = body;
  }
  // `base` carries only what the file had nowhere (decision 0013's base stage):
  // the goal's date; the body numbers already live in `body`
  if (stated.goalDate) {
    out.base = { ...(existing?.base ?? {}), goal: { ...(existing?.base?.goal ?? {}), date: stated.goalDate } };
  }
  if (stated.reason?.trim()) {
    out.targetOverride = { reason: stated.reason.trim(), on: stated.todayIso, calories: out.macros.calories };
  }
  return out;
}

/** how a refusal names an allergen family (seatGuestOnDay, shrike item 20) */
const FAMILY_WORDS = {
  nuts: "tree nuts",
  peanuts: "peanut",
  dairy: "dairy",
  gluten: "gluten",
  eggs: "egg",
  soy: "soy",
  fish: "fish",
  shellfish: "shellfish",
  sesame: "sesame",
};

/**
 * The allergen family a matched avoid term belongs to, for the person whose
 * avoid list it is ("curry roux" for someone avoiding dairy is "dairy"). A
 * @param {string} term the avoid term that matched (recipeConflicts "contains <term>")
 * @param {string[] | undefined} avoid
 * @returns {string | null}
 */
export function allergenFamilyOf(term, avoid) {
  const t = String(term ?? "").toLowerCase();
  const mine = new Set((avoid ?? []).map((x) => String(x).toLowerCase()));
  for (const [family, terms] of Object.entries(ALLERGEN_TERMS)) {
    if (!terms.includes(t)) continue;
    const held = terms.filter((x) => mine.has(x)).length;
    if (held >= 2 || mine.has(family)) return FAMILY_WORDS[/** @type {keyof typeof FAMILY_WORDS} */ (family)] ?? family;
  }
  return null;
}
