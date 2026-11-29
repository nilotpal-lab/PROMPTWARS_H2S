/**
 * @fileoverview Shared safe DOM element helpers (document.createElement + textContent only; zero raw HTML sinks).
 */

/**
 * Create an HTML element with optional class name and textContent.
 * @param {string} tag
 * @param {string | null} [className]
 * @param {string | number | null} [text]
 * @returns {HTMLElement}
 */
export function el(tag, className = null, text = null) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== null && text !== undefined) {
    node.textContent = String(text);
  }
  return node;
}

/**
 * Safely assign textContent on a nullable DOM element.
 * @param {Element | null | undefined} node
 * @param {string | number} value
 */
export function setText(node, value) {
  if (node) {
    node.textContent = String(value);
  }
}

/**
 * Safely look up an own string value in a dictionary object, falling back if absent.
 * @param {Record<string, any> | null | undefined} map
 * @param {string | null | undefined} key
 * @param {string} [fallback]
 * @returns {string}
 */
export function pickOwnString(map, key, fallback = '') {
  if (!map || !key || !Object.hasOwn(map, key)) {
    return fallback;
  }
  const value = Reflect.get(map, key);
  return typeof value === 'string' ? value : fallback;
}
