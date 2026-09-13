/*
 * Tracks completed UI steps (hyperlinks visited, legal boxes checked, etc.)
 * so Haiku does not repeat them on the same signup screen.
 */

export function normalizeFlowFlag(key) {
  return String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

export function createFlowFlags() {
  const done = new Map();

  return {
    mark(key, meta = {}) {
      const id = normalizeFlowFlag(key);
      if (!id) return id;
      done.set(id, { key: String(key), at: new Date().toISOString(), ...meta });
      return id;
    },
    has(key) {
      return done.has(normalizeFlowFlag(key));
    },
    list() {
      return [...done.values()];
    },
    ids() {
      return [...done.keys()];
    },
  };
}

export function annotateLinks(links, flowFlags) {
  return (links || []).map((link) => ({
    ...link,
    done: flowFlags?.has(link.text) ?? false,
    flag: normalizeFlowFlag(link.text),
  }));
}
