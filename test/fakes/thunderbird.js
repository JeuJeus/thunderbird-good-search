// A small in-memory stand-in for the parts of Thunderbird's MailExtension API we use.

const event = () => {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    fire: (...args) => Promise.all(listeners.map((fn) => fn(...args))),
    listeners,
  };
};

export const folder = (id, extra = {}) => ({ id, accountId: "acc", name: id, path: `/${id}`, ...extra });

export const header = (id, folderObj, extra = {}) => ({
  id,
  headerMessageId: `${id}@example.com`,
  subject: `Subject ${id}`,
  author: "Ann <ann@example.com>",
  recipients: ["me@example.com"],
  ccList: [],
  bccList: [],
  date: new Date(Date.UTC(2026, 0, 1) + id * 1000),
  read: true,
  flagged: false,
  folder: folderObj,
  ...extra,
});

/**
 * @param {{folders: object[], messages: Record<string, object[]>, pageSize?: number}} mail
 */
export const fakeApi = ({ folders, messages, pageSize = 2 }) => {
  const lists = new Map();
  let nextList = 0;

  const paginate = (items) => {
    const [first, ...rest] = chunk(items, pageSize);
    const id = rest.length ? `list${nextList++}` : null;
    if (id) lists.set(id, rest);
    return { id, messages: first ?? [] };
  };

  const continueList = async (id) => {
    const [next, ...rest] = lists.get(id);
    lists.delete(id);
    const newId = rest.length ? `list${nextList++}` : null;
    if (newId) lists.set(newId, rest);
    return { id: newId, messages: next };
  };

  // getFull returns a message's `mime` tree, or builds one from its text `parts`
  // ([{contentType, content}]) or `body` (text/plain), and its `attachments` (file names).
  // An `encrypted` message is decrypted like Thunderbird does, unless `{decrypt: false}`.
  const byId = () =>
    new Map(
      Object.values(messages)
        .flat()
        .map((m) => [m.id, m]),
    );
  const textRequests = [];
  const textPartsOf = (message) =>
    message.parts ?? (message.body === undefined ? [] : [{ contentType: "text/plain", content: message.body }]);
  const getFull = async (id, options = {}) => {
    textRequests.push(id);
    const message = byId().get(id);
    if (!message || message.unreadable) throw new Error(`cannot read message ${id}`);
    if (message.encrypted && options.decrypt === false) {
      return {
        contentType: "multipart/encrypted",
        decryptionStatus: "skipped",
        parts: [
          { contentType: "application/pgp-encrypted", body: "Version: 1" },
          { contentType: "application/octet-stream", name: "encrypted.asc", body: "-----BEGIN PGP MESSAGE-----" },
        ],
      };
    }
    if (message.mime) return message.mime;
    const texts = textPartsOf(message);
    return {
      contentType: "multipart/mixed",
      ...(message.encrypted ? { decryptionStatus: "success" } : {}),
      parts: [
        ...texts.map(({ contentType, content }) => ({ contentType, body: content })),
        ...(message.attachments ?? []).map((name) => ({
          contentType: "application/octet-stream",
          name,
          headers: { "content-disposition": ["attachment"] },
        })),
      ],
    };
  };

  const listed = [];
  return {
    listed,
    textRequests,
    messengerUtilities: {
      convertToPlainText: async (html) => html.replace(/<[^>]*>/g, " ").trim(),
    },
    paginate,
    folders: {
      query: async () => folders,
      onCreated: event(),
      onRenamed: event(),
      onMoved: event(),
      onDeleted: event(),
    },
    messages: {
      list: async (folderId) => {
        listed.push(folderId);
        if (!(folderId in messages)) throw new Error(`no such folder ${folderId}`);
        return paginate(messages[folderId]);
      },
      continueList,
      getFull,
      onNewMailReceived: event(),
      onCopied: event(),
      onMoved: event(),
      onDeleted: event(),
      onUpdated: event(),
    },
  };
};

const chunk = (items, size) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size)).map((page) =>
    page.map((m) => ({ ...m })),
  );
