// SPDX-License-Identifier: AGPL-3.0-or-later

import { parseQuery, refines } from "./query.js";
import { search } from "./search.js";

/**
 * Remembers the previous search so that a refining query (the user typing on)
 * only scans the previous matches instead of the whole index.
 * `index` is `{version, entries}`; a new version starts the narrowing over.
 */
export const createSearchSession = ({ onScan = () => {} } = {}) => {
  let previous = null;

  return {
    search(index, input, options) {
      const query = parseQuery(input);
      const narrow = previous && previous.version === index.version && refines(query, previous.query);
      const entries = narrow ? previous.matched : index.entries;
      onScan(entries);
      const result = search(entries, query, options);
      previous = { version: index.version, query, matched: result.matched };
      return result;
    },
  };
};
