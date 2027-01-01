// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Building and updating the extension's pages. Elements are changed through
// DOM methods (attributes, children), not by assigning their properties.

/** A new element with a class (none for "") and children. */
export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  children: readonly (Node | string)[] = [],
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.setAttribute("class", className);
  node.append(...children);
  return node;
};

/** The page's element with this id, of this type; throws if the page lacks it. */
export const byId = <T extends HTMLElement>(id: string, type: new () => T): T => {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`The page has no ${type.name} #${id}`);
  return node;
};

export const setText = (node: Element, text: string): void => {
  node.replaceChildren(text);
};

export const setHidden = (node: Element, hidden: boolean): void => {
  node.toggleAttribute("hidden", hidden);
};

/** Replace an input's text, then put the cursor at `cursor`, or select the text if it is "select". */
export const setInputText = (input: HTMLInputElement, text: string, cursor: number | "select"): void => {
  input.setRangeText(text, 0, input.value.length, cursor === "select" ? "select" : "end");
  if (cursor !== "select") input.setSelectionRange(cursor, cursor);
};

/**
 * Check or uncheck a checkbox or radio button. Its state is a property: once
 * the user has clicked it, the `checked` attribute no longer decides it.
 */
export const setChecked = (input: HTMLInputElement, checked: boolean): void => {
  // eslint-disable-next-line functional/immutable-data, no-param-reassign -- a form control's state can only be set as a property
  input.checked = checked;
};

/** Choose a select's option by value. Like `checked`, the choice is a property. */
export const setSelected = (select: HTMLSelectElement, value: string): void => {
  // eslint-disable-next-line functional/immutable-data, no-param-reassign -- a form control's state can only be set as a property
  select.value = value;
};
