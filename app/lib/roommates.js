import { patchProfiles, read, write } from "./store.js";
import { householdPathFor, normalizeHousehold, setMemberRoles } from "./household.js";

/**
 * Put `id` in `household` as an eater and point their profile at it.
 * @param {string} household the house to join (the linker's own)
 * @param {string} me the person doing the linking (must be allowed to assign roles)
 * @param {string} id the person being linked
 * @returns {Promise<{ ok: boolean, note: string }>}
 */
export async function addHousemate(household, me, id) {
  const path = householdPathFor(household);
  const raw = /** @type {Record<string, any> | null} */ (await read(path, { raw: true }));
  const hh = normalizeHousehold(raw);
  const res = setMemberRoles(hh, me, id, ["eater"]);
  if (!res.changed && !hh.members.some((m) => m.id === id)) return { ok: false, note: res.reason };
  const ok = await patchProfiles((list) =>
    list.map((x) => {
      if (x.id !== id) return x;
      const rest = { ...x };
      delete rest.household;
      return household === "home" ? rest : { ...rest, household };
    }),
  );
  if (!ok) return { ok: false, note: "the profile list was unreachable, so nobody moved" };
  if (res.changed) {
    await write(path, { ...(raw ?? {}), members: res.household.members }, { raw: true });
  }
  return { ok: true, note: "linked: they now share this kitchen's meals, pantry and trip" };
}
