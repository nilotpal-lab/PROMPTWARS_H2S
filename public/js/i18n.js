/**
 * @fileoverview Bilingual (English / Hindi) localization helpers built over I18N_STRINGS.
 */

import { I18N_STRINGS } from './i18n-strings.js';

export { I18N_STRINGS };

const OPTION_KEYS = Object.freeze({
  'mask-select': [
    ['n95', 'mask_n95'],
    ['surgical', 'mask_surgical'],
    ['cloth', 'mask_cloth'],
    ['none', 'mask_none']
  ],
  'purifier-select': [
    ['none', 'purifier_none'],
    ['diy_cr_box', 'purifier_diy_cr_box'],
    ['hepa_purifier', 'purifier_hepa_purifier']
  ],
  'commute-from-select': [
    ['petrol_car', 'commute_petrol_car'],
    ['diesel_cab', 'commute_diesel_cab'],
    ['two_wheeler', 'commute_two_wheeler'],
    ['metro_bus', 'commute_metro_bus'],
    ['ev', 'commute_ev']
  ],
  'commute-to-select': [
    ['metro_bus', 'commute_metro_bus'],
    ['ev', 'commute_ev'],
    ['wfh', 'commute_wfh'],
    ['anti_idling', 'commute_anti_idling'],
    ['petrol_car', 'commute_petrol_car']
  ]
});

/**
 * Return localized dictionary for 'en' or 'hi'.
 * @param {string} lang
 * @returns {Record<string, any>}
 */
export function getStrings(lang) {
  return lang === 'hi' ? I18N_STRINGS.hi : I18N_STRINGS.en;
}

/**
 * Format numeric values cleanly with locale-aware Indian grouping.
 * @param {number} value
 * @param {string} [lang]
 * @param {number} [maxDecimals]
 * @returns {string}
 */
export function formatNumber(value, lang = 'en', maxDecimals = 0) {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const locale = lang === 'hi' ? 'hi-IN' : 'en-IN';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: maxDecimals }).format(value);
}

/**
 * Sync #profile-select options dynamically to ONLY the checked household profiles.
 * @param {Document} doc
 * @param {readonly string[]} checkedProfiles
 * @param {string} selectedProfile
 * @param {'en' | 'hi'} lang
 */
export function syncProfileSelectOptions(doc, checkedProfiles, selectedProfile, lang) {
  const rawEl = doc.getElementById('profile-select');
  if (!rawEl || rawEl.tagName !== 'SELECT') {
    return;
  }
  const select = /** @type {HTMLSelectElement} */ (rawEl);
  const dict = getStrings(lang);
  const validList = checkedProfiles.length > 0 ? checkedProfiles : ['commuter'];
  const options = validList.map((id) => {
    const opt = doc.createElement('option');
    opt.value = id;
    const key = `prof_${id}`;
    opt.textContent = String(Object.hasOwn(dict, key) ? Reflect.get(dict, key) : id);
    return opt;
  });
  select.replaceChildren(...options);
  select.value = validList.includes(selectedProfile) ? selectedProfile : validList[0];
}

/**
 * Copy dictionary values onto elements matching a localization attribute.
 * @param {Document} doc
 * @param {Record<string, any>} dict
 * @param {string} attrName
 * @param {string} targetAttr
 */
function localizeAttrTargets(doc, dict, attrName, targetAttr) {
  for (const el of doc.querySelectorAll(`[${attrName}]`)) {
    const key = el.getAttribute(attrName);
    if (key && Object.hasOwn(dict, key) && typeof Reflect.get(dict, key) === 'string') {
      el.setAttribute(targetAttr, Reflect.get(dict, key));
    }
  }
}

/**
 * Localize `<option>` labels for static select controls without selector interpolation.
 * @param {Document} root
 * @param {Record<string, any>} dict
 */
function localizeSelectOptions(root, dict) {
  for (const [selectId, pairs] of Object.entries(OPTION_KEYS)) {
    const rawSelect = root.getElementById ? root.getElementById(selectId) : null;
    if (!rawSelect || rawSelect.tagName !== 'SELECT') {
      continue;
    }
    const select = /** @type {HTMLSelectElement} */ (rawSelect);
    for (const option of Array.from(select.options)) {
      const match = pairs.find(([optVal]) => optVal === option.value);
      const dictKey = match ? match[1] : null;
      if (dictKey && Object.hasOwn(dict, dictKey) && typeof Reflect.get(dict, dictKey) === 'string') {
        option.textContent = Reflect.get(dict, dictKey);
      }
    }
  }
}

/**
 * Apply localized static strings, <title>, aria labels, alt text, placeholders, and <html lang>.
 * @param {Document} doc
 * @param {'en' | 'hi'} lang
 */
export function applyStaticI18n(doc, lang) {
  const safeLang = lang === 'hi' ? 'hi' : 'en';
  const dict = getStrings(safeLang);
  if (doc.documentElement) {
    doc.documentElement.lang = safeLang;
  }
  doc.title = String(dict.pageTitle);

  for (const el of doc.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key && Object.hasOwn(dict, key) && typeof Reflect.get(dict, key) === 'string') {
      el.textContent = Reflect.get(dict, key);
    }
  }

  localizeAttrTargets(doc, dict, 'data-i18n-aria', 'aria-label');
  localizeAttrTargets(doc, dict, 'data-i18n-alt', 'alt');
  localizeAttrTargets(doc, dict, 'data-i18n-placeholder', 'placeholder');
  localizeSelectOptions(doc, dict);
}
