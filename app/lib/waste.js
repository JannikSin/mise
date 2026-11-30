
/**
 * One waste event per tossed row: what it was, when it was written off, and
 * why. `reason` today is always "expired" (the auto-expiry sweep); a manual
 * @param {Record<string, any> | null | undefined} existing waste.json as read
 * @param {Record<string, any>[]} rows the pantry rows being written off
 * @param {string} todayIso
 * @param {string} [reason]
 * @returns {{ events: Record<string, any>[] }}
 */
export function appendWaste(existing, rows, todayIso, reason = "expired") {
  const events = Array.isArray(existing?.events) ? existing.events.slice() : [];
  const seen = new Set(events.map((/** @type {any} */ e) => e.id));
  for (const r of rows) {
    const rowId = r.id ?? null;
    const id = `${rowId ?? `f:${String(r.food ?? "")}|${r.added ?? ""}`}|${todayIso}|${reason}`;
    if (seen.has(id)) continue;
    seen.add(id);
    events.push({
      id,
      date: todayIso,
      reason,
      rowId,
      food: String(r.food ?? ""),
      ...(r.qty != null && r.qty !== "" ? { qty: r.qty } : {}),
      ...(r.added ? { added: r.added } : {}),
      ...(r.location ? { location: r.location } : {}),
    });
  }
  return { events };
}

