// Pure slot bookkeeping. data = { active: number|null, slots: { "<n>": { number, email, added } } }
export const empty = () => ({ active: null, slots: {} });

export const findByEmail = (data, email) =>
  Object.values(data.slots).find((s) => s.email.toLowerCase() === String(email).toLowerCase());

export const nextNumber = (data) => Math.max(0, ...Object.values(data.slots).map((s) => s.number)) + 1;

// Existing email -> same slot; otherwise new slot. Returns { data, number, created }.
export function upsert(data, email, added = new Date().toISOString()) {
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

export function remove(data, number) {
  const { [number]: _gone, ...slots } = data.slots;
  return { ...data, active: data.active === number ? null : data.active, slots };
}

// Accounts in display order: alphabetical by email (case-insensitive), whatever order they were added in.
export const sorted = (data) => Object.values(data.slots).sort((a, b) => a.email.localeCompare(b.email, undefined, { sensitivity: 'base' }) || a.number - b.number);
