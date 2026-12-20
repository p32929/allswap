// Pure slot bookkeeping. data = { active: number|null, slots: { "<n>": { number, email, added } } }
export const empty = () => ({ active: null, slots: {} });

export const findByEmail = (data, email) =>
  Object.values(data.slots).find((s) => s.email.toLowerCase() === String(email).toLowerCase());

export const nextNumber = (data) => Math.max(0, ...Object.values(data.slots).map((s) => s.number)) + 1;

// Existing email -> same slot; otherwise new slot. Returns { data, number, created }.
// removed: emails the user removed while signed in to them; they're not auto-saved again (adding them back clears it).
const unremove = (data, email) => (data.removed?.length ? { ...data, removed: data.removed.filter((e) => e.toLowerCase() !== String(email).toLowerCase()) } : data);
export const wasRemoved = (data, email) => (data.removed ?? []).some((e) => e.toLowerCase() === String(email).toLowerCase());

export function upsert(data, email, added = new Date().toISOString()) {
  data = unremove(data, email);
  const hit = findByEmail(data, email);
  if (hit) return { data: { ...data, slots: { ...data.slots, [hit.number]: { ...hit, email } } }, number: hit.number, created: false };
  const number = nextNumber(data);
  return { data: { ...data, slots: { ...data.slots, [number]: { number, email, added } } }, number, created: true };
}

// "2" -> slot 2, "a@b.c" -> by email. Returns the slot or throws.
export function resolve(data, arg) {
  const s = /^\d+$/.test(arg ?? '') ? data.slots[Number(arg)] : findByEmail(data, arg);
  if (!s) throw new Error(`no such account: ${arg}`);
  return s;
}

export function remove(data, number, { live = false } = {}) { // live: the user is still signed in to it
  const { [number]: gone, ...slots } = data.slots;
  const removed = live && gone ? [...new Set([...(data.removed ?? []), gone.email])] : data.removed;
  return { ...data, active: data.active === number ? null : data.active, slots, ...(removed ? { removed } : {}) };
}

// Accounts in display order: alphabetical by email (case-insensitive), whatever order they were added in.
export const sorted = (data) => Object.values(data.slots).sort((a, b) => a.email.localeCompare(b.email, undefined, { sensitivity: 'base' }) || a.number - b.number);
