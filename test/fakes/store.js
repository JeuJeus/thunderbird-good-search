export const fakeStore = (records = [], meta = {}) => {
  const data = new Map(records.map((r) => [r.id, r]));
  const metaMap = new Map(Object.entries(meta));
  return {
    data,
    meta: metaMap,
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

export const fakeSession = (current = false) => ({
  isCurrent: async () => current,
  claim: async () => {
    current = true;
  },
});
