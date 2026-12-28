// SPDX-License-Identifier: AGPL-3.0-or-later

/** Progress of the text index while it reads messages, e.g. " · text 41,200/100,000". */
const textProgress = (text) => {
  if (text?.state === "loading") return ` · loading text index (${text.done.toLocaleString()})`;
  if (text?.state === "indexing") return ` · text ${text.done.toLocaleString()}/${text.total.toLocaleString()}`;
  return "";
};

/**
 * The status line: a notice if there is one, else the index state and, for a
 * query (`hasQuery`), how many messages it found.
 */
export const statusText = ({ status, total, notice, hasQuery }) => {
  if (notice) return notice;
  if (!status) return "";
  const count = `${status.messages.toLocaleString()} messages${textProgress(status.text)}`;
  const found = hasQuery ? `${total.toLocaleString()} found · ` : "";
  if (status.state === "loading") return "Loading index…";
  if (status.state === "indexing")
    return `${found}Indexing… ${count} (${status.foldersDone}/${status.foldersTotal} folders)`;
  return `${found}${count}`;
};
