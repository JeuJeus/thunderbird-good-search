export const fakeStore = (records = [], meta = {}, bodyList = []) => {
  const data = new Map(records.map((r) => [r.id, r]));
  const metaMap = new Map(Object.entries(meta));
  const bodies = new Map(bodyList.map((b) => [b.key, b]));
  return {
    data,
    meta: metaMap,
    bodies,
    async *loadBodyTokens(batchSize = 2) {
      const all = [...bodies.values()].map(({ key, tokens, attachments }) => ({
        key,
        tokens: [...tokens],
        attachments,
      }));
      for (let i = 0; i < all.length; i += batchSize) yield all.slice(i, i + batchSize);
    },
    putBodies: async (list) => list.forEach((b) => bodies.set(b.key, { ...b, tokens: [...b.tokens] })),
    deleteBodies: async (keys) => keys.forEach((key) => bodies.delete(key)),
    getBodyTexts: async (keys) => new Map(keys.filter((k) => bodies.has(k)).map((k) => [k, bodies.get(k).text])),
    loadAll: async () => [...data.values()],
    putAll: async (rs) => rs.forEach((r) => data.set(r.id, r)),
    deleteIds: async (ids) => ids.forEach((id) => data.delete(id)),
    clear: async () => {
      data.clear();
      metaMap.clear();
    },
    getMeta: async (key) => metaMap.get(key),
    setMeta: async (key, value) => metaMap.set(key, value),
  };
};

export const fakeSession = (current = false) => {
  let claimed = current;
  return {
    isCurrent: async () => claimed,
    claim: async () => {
      claimed = true;
    },
  };
};
