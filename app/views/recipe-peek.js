import { html } from "htm/preact";
import { useEffect } from "preact/hooks";
import { cookPlan, scaleQty } from "../lib/portions.js";
import { formatRecipeQty } from "../lib/shopping.js";
import { rotateComponents, rotates, rotationNoun } from "../lib/rotate.js";
import { localIsoDate } from "../lib/dates.js";

/**
 * The recipe a planned meal opens into (David, 2026-07-27: with dragging gone,
 * "when you click on an item you should get a pop up of the recipe and be able
 * @param {{
 *   recipe: Record<string, any> | null,
 *   servings?: number,
 *   date?: string,
 *   entryId?: string,
 *   tableId?: string,
 *   unshopped?: boolean,
 *   onClose: () => void
 * }} props
 */
export function RecipePeek({
  recipe,
  servings,
  date = undefined,
  entryId,
  tableId,
  unshopped = false,
  onClose,
}) {
  useEffect(() => {
    const onKey = (/** @type {KeyboardEvent} */ e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    window.addEventListener("hashchange", onClose);
    return () => window.removeEventListener("hashchange", onClose);
  }, [onClose]);

  if (!recipe) return null;
  const plan = cookPlan(recipe, servings);
  const cookHref = `#/recipe/${encodeURIComponent(recipe.id)}?from=plan&servings=${
    servings && servings > 0 ? servings : (recipe.servings ?? 1)
  }${entryId ? `&entry=${encodeURIComponent(entryId)}` : ""}${
    tableId ? `&table=${encodeURIComponent(tableId)}` : ""
  }${date ? `&date=${encodeURIComponent(date)}` : ""}`;
  const rotating = rotates(recipe);
  const noun = rotationNoun(recipe);
  const rotationDate = date ?? localIsoDate(new Date());
  const chosen = rotating ? rotateComponents(recipe.rotation, rotationDate) : null;
  const ratio = plan.eatServings / Math.max(1, Number(recipe.servings) || 1);
  const rows = chosen
    ? chosen.picks.map((/** @type {any} */ c) => ({
        ...c,
        qty: scaleQty(Number(c.qty) || 0, c.unit, ratio),
      }))
    : plan.ingredients;
  const picked = new Set((chosen?.picks ?? []).map((/** @type {any} */ c) => c.food));
  const offShelf = chosen
    ? (recipe.rotation.pool ?? [])
        .filter((/** @type {any} */ c) => !picked.has(c.food))
        .map((/** @type {any} */ c) => c.food)
    : [];

  return html`
    <div
      class="peek-overlay"
      role="dialog"
      aria-modal="true"
      aria-label=${recipe.name}
      onClick=${(/** @type {any} */ e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="peek-card">
        <div class="peek-head">
          <h2>${recipe.name}</h2>
          <button class="peek-close" aria-label="Close recipe" onClick=${onClose}>✕</button>
        </div>
        <div class="d num peekmacros">
          ${recipe.nutrition?.calories} kcal · ${recipe.nutrition?.protein}P ·
          ${recipe.nutrition?.carbs}C · ${recipe.nutrition?.fat}F
          ${
            plan.eatServings && plan.mode !== "bowl"
              ? html` · ${plan.eatServings} serving${plan.eatServings === 1 ? "" : "s"}`
              : ""
          }
        </div>
        ${plan.note && html`<p class="hint">${plan.note}</p>`}
        ${
          unshopped &&
          html`<p class="hint peekreceipt">
            No receipt scanned for this week yet, so nothing here is confirmed bought. Cook it
            anyway if you already have the food. <a class="secondary linkbtn receiptbtn" href="#/list">SCAN THE RECEIPT →</a>
          </p>`
        }
        <h3 class="block-title">${rotating ? `Ingredients · today's ${noun}` : "Ingredients"}</h3>
        ${
          chosen &&
          html`<p class="hint">
            ${`${chosen.rotated.length} of ${recipe.rotation.pool.length} toppings, chosen for ${rotationDate}. Same day, same ${noun}.`}
          </p>`
        }
        <div class="slots">
          ${rows.map(
            (/** @type {any} */ ing, /** @type {number} */ i) => html`
              <div class="checkrow static" key=${`${ing.food}-${i}`}>
                <span class="food"
                  >${ing.food}${ing.staple ? html` <span class="tag">staple</span>` : ""}</span
                >
                <span class="q num">${formatRecipeQty(ing.qty, ing.unit)}</span>
              </div>
            `,
          )}
          ${(rows ?? []).length === 0 && html`<div class="empty">no ingredients recorded</div>`}
        </div>
        ${
          offShelf.length > 0 &&
          html`<p class="hint">${`Not in today's ${noun}: ${offShelf.join(" · ")}`}</p>`
        }
        <div class="actions wrap peekactions">
          <a class="ask linkbtn" href=${cookHref} onClick=${onClose}
            >👩‍🍳 COOK IT
            <small>full recipe · timer · steps</small>
          </a>
        </div>
      </div>
    </div>
  `;
}
