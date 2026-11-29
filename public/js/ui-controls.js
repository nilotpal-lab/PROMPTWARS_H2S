/**
 * @fileoverview UI control bindings, accessible form validation helpers, WAI-ARIA APG tabs,
 * native/fallback copilot dialog focus management, and household simulator input readers.
 */

import { clamp } from '../lib/aqi.js';
import { getStrings, syncProfileSelectOptions } from './i18n.js';
import { PROFILE_PARAMS, PROFILE_RISK_ORDER, getTodayIstKey } from './state.js';
import { buildIcsContent } from './renderers.js';

export const TAB_ORDER = ['routine', 'iaq', 'swaps', 'impact'];

/**
 * Toggle the `inert` state on top-level page landmarks when using non-showModal dialog fallback.
 * @param {Document | null} doc
 * @param {boolean} inert
 */
export function toggleBackgroundInert(doc, inert) {
  if (!doc) {
    return;
  }
  for (const selector of ['header', 'main', 'footer']) {
    const landmark = /** @type {(HTMLElement & { inert?: boolean }) | null} */ (doc.querySelector(selector));
    if (!landmark) {
      continue;
    }
    landmark.inert = inert;
    if (inert) {
      landmark.setAttribute('inert', '');
    } else {
      landmark.removeAttribute('inert');
    }
  }
}

/**
 * Open or close the copilot `<dialog>` using native modal APIs with an `inert` landmark fallback.
 * @param {Record<string, any> | null} dialog
 * @param {boolean} open
 * @param {Document | null} [doc]
 */
export function setDialogOpen(dialog, open, doc = null) {
  if (!dialog) {
    return;
  }
  const ownerDoc = doc || dialog.ownerDocument;
  if (open) {
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
      toggleBackgroundInert(ownerDoc, true);
    }
    return;
  }
  if (typeof dialog.close === 'function') {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
    toggleBackgroundInert(ownerDoc, false);
  }
}

/**
 * Activate a tab by key and update roving tabindex + hidden panels per WAI-ARIA APG.
 * @param {Document} doc
 * @param {string} targetId
 * @param {boolean} [moveFocus]
 */
export function activateTab(doc, targetId, moveFocus = false) {
  for (const id of TAB_ORDER) {
    const tab = doc.getElementById(`tab-${id}`);
    const panel = doc.getElementById(`panel-${id}`);
    const selected = id === targetId;
    if (tab) {
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.setAttribute('tabindex', selected ? '0' : '-1');
      if (selected && moveFocus) {
        tab.focus();
      }
    }
    if (panel) {
      panel.hidden = !selected;
    }
  }
}

/**
 * Resolve the next tab index for WAI-ARIA APG tablist keyboard navigation.
 * @param {string} key
 * @param {number} currentIdx
 * @returns {number}
 */
function nextTabIndexForKey(key, currentIdx) {
  /** @type {Record<string, number>} */
  const map = {
    ArrowRight: (currentIdx + 1) % TAB_ORDER.length,
    ArrowLeft: (currentIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length,
    Home: 0,
    End: TAB_ORDER.length - 1
  };
  return Object.hasOwn(map, key) ? Reflect.get(map, key) : -1;
}

/**
 * Bind WAI-ARIA APG keyboard navigation (ArrowLeft, ArrowRight, Home, End) and clicks on tablist.
 * @param {Document} doc
 * @param {AbortSignal} signal
 * @param {(tabId: string) => void} [onSelect]
 */
export function bindTabs(doc, signal, onSelect) {
  for (const [idx, id] of TAB_ORDER.entries()) {
    const tab = doc.getElementById(`tab-${id}`);
    if (!tab) {
      continue;
    }
    tab.addEventListener('click', () => {
      activateTab(doc, id, false);
      onSelect?.(id);
    }, { signal });
    tab.addEventListener('keydown', (event) => {
      const nextIdx = nextTabIndexForKey(event.key, idx);
      if (nextIdx < 0) {
        return;
      }
      event.preventDefault();
      const nextId = TAB_ORDER[nextIdx];
      activateTab(doc, nextId, true);
      onSelect?.(nextId);
    }, { signal });
  }
}

/**
 * Sync `.is-selected` styling class with checkbox state across simulator chips and toggles.
 * @param {Document} doc
 */
export function updateSelectedCheckboxStyles(doc) {
  for (const rawBox of doc.querySelectorAll('.chip-check input, .toggle-row input')) {
    const box = /** @type {HTMLInputElement} */ (rawBox);
    box.parentElement?.classList.toggle('is-selected', Boolean(box.checked));
  }
}

/**
 * Mark an input as invalid, link it to an inline alert element, and display the error message.
 * @param {HTMLElement | null} inputEl
 * @param {string} describedById
 * @param {HTMLElement | null} errorEl
 * @param {string} msg
 */
export function setFieldInvalid(inputEl, describedById, errorEl, msg) {
  if (inputEl) {
    inputEl.setAttribute('aria-invalid', 'true');
    if (describedById) {
      inputEl.setAttribute('aria-describedby', describedById);
    }
  }
  if (errorEl) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }
}

/**
 * Clear invalid attributes and hide the associated inline error element.
 * @param {HTMLElement | null} inputEl
 * @param {HTMLElement | null} errorEl
 */
export function clearFieldInvalid(inputEl, errorEl) {
  if (inputEl) {
    inputEl.removeAttribute('aria-invalid');
    inputEl.removeAttribute('aria-describedby');
  }
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
}

/**
 * Toggle `aria-disabled` on an interactive button without removing it from the focus order.
 * @param {Element | null} btn
 * @param {boolean} disabled
 */
export function setButtonAriaDisabled(btn, disabled) {
  if (!btn) {
    return;
  }
  if (disabled) {
    btn.setAttribute('aria-disabled', 'true');
  } else {
    btn.removeAttribute('aria-disabled');
  }
}

/**
 * Read and clamp a numeric input field from the DOM.
 * @param {Document} doc
 * @param {string} id
 * @param {number} min
 * @param {number} max
 * @returns {number | undefined}
 */
function readNumField(doc, id, min, max) {
  const input = /** @type {HTMLInputElement | null} */ (doc.getElementById(id));
  const raw = input?.value;
  if (raw === undefined || String(raw).trim() === '') {
    return undefined;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return undefined;
  }
  return clamp(num, min, max);
}

/**
 * Read and validate a numeric input against bounds, updating inline `aria-invalid` state.
 * @param {Document} doc
 * @param {string} inputId
 * @param {string} errorId
 * @param {{ min: number, max: number, emptyValue: number, invalidFallback: number, errorMessage: string }} options
 * @returns {number}
 */
function readValidatedNumericInput(doc, inputId, errorId, options) {
  const inputEl = /** @type {HTMLInputElement | null} */ (doc.getElementById(inputId));
  const errorEl = doc.getElementById(errorId);
  const rawStr = inputEl ? String(inputEl.value).trim() : '';
  if (rawStr === '') {
    clearFieldInvalid(inputEl, errorEl);
    return options.emptyValue;
  }
  const num = Number(rawStr);
  if (!Number.isFinite(num) || num < options.min || num > options.max) {
    setFieldInvalid(inputEl, errorId, errorEl, options.errorMessage);
    return options.invalidFallback;
  }
  clearFieldInvalid(inputEl, errorEl);
  return num;
}

/**
 * Read checked state of an input element by ID safely.
 * @param {Document} doc
 * @param {string} id
 * @returns {boolean}
 */
function readCheckedById(doc, id) {
  const el = /** @type {HTMLInputElement | null} */ (doc.getElementById(id));
  return Boolean(el?.checked);
}

/**
 * Read the four indoor smoke and ventilation habit checkboxes from the DOM.
 * @param {Document} doc
 * @returns {{ noExhaustTadka: boolean, indoorIncenseOrCoil: boolean, dryJhaduSweeping: boolean, sealed24hNoFlush: boolean }}
 */
function readDomToggles(doc) {
  return {
    noExhaustTadka: readCheckedById(doc, 'toggle-tadka'),
    indoorIncenseOrCoil: readCheckedById(doc, 'toggle-incense'),
    dryJhaduSweeping: readCheckedById(doc, 'toggle-jhadu'),
    sealed24hNoFlush: readCheckedById(doc, 'toggle-sealed')
  };
}

/**
 * Read a `<select>` element's current value with a safe fallback.
 * @param {Document} doc
 * @param {string} id
 * @param {string} fallback
 * @returns {string}
 */
function readSelectVal(doc, id, fallback) {
  const el = /** @type {HTMLSelectElement | null} */ (doc.getElementById(id));
  return el && el.value ? el.value : fallback;
}

/**
 * Read checked household profiles, restoring `commuter` fallback when all are unchecked.
 * @param {Document} doc
 * @returns {{ profile: string, profiles: string[] }}
 */
function readProfileSelection(doc) {
  const checkedNodes = doc.querySelectorAll('input[name="profiles[]"]:checked');
  const checked = Array.from(checkedNodes, (node) => /** @type {HTMLInputElement} */ (node).value);
  if (checked.length === 0) {
    const fallbackBox = /** @type {HTMLInputElement | null} */ (doc.querySelector('input[name="profiles[]"][value="commuter"]'));
    if (fallbackBox) {
      fallbackBox.checked = true;
    }
  }
  const profiles = checked.length > 0 ? checked : ['commuter'];
  const selectVal = readSelectVal(doc, 'profile-select', '');
  const profile = profiles.includes(selectVal) ? selectVal : profiles[0];
  return { profile, profiles };
}

/**
 * Read full household simulator inputs from DOM form controls.
 * @param {Document} doc
 * @param {Record<string, any>} currentHousehold
 * @param {'en' | 'hi'} lang
 * @returns {Record<string, any>}
 */
export function readHouseholdFromDom(doc, currentHousehold, lang) {
  const dict = getStrings(lang);
  const { profile, profiles } = readProfileSelection(doc);
  const actionNodes = doc.querySelectorAll('input[name="communityActions[]"]:checked');
  const communityActions = Array.from(actionNodes, (node) => /** @type {HTMLInputElement} */ (node).value);
  const dailyKm = readValidatedNumericInput(doc, 'daily-km-input', 'daily-km-error', {
    min: 0,
    max: 200,
    emptyValue: 0,
    invalidFallback: 0,
    errorMessage: String(dict.invalidDailyKmError)
  });
  const commuteDaysPerWeek = readValidatedNumericInput(doc, 'commute-days-input', 'commute-days-error', {
    min: 1,
    max: 7,
    emptyValue: 5,
    invalidFallback: 5,
    errorMessage: String(dict.invalidCommuteDaysError)
  });
  const profileSpec = Object.hasOwn(PROFILE_PARAMS, profile)
    ? Reflect.get(PROFILE_PARAMS, profile)
    : PROFILE_PARAMS.commuter;

  return {
    ...currentHousehold,
    profile,
    profiles,
    maskType: readSelectVal(doc, 'mask-select', 'n95'),
    purifierMode: readSelectVal(doc, 'purifier-select', 'none'),
    roomVolumeM3: readNumField(doc, 'room-volume-range', 10, 500) ?? 36,
    outdoorHours: readNumField(doc, 'outdoor-hours-range', 0, 16) ?? profileSpec.defaultOutdoorHours,
    commuteFrom: readSelectVal(doc, 'commute-from-select', 'petrol_car'),
    commuteTo: readSelectVal(doc, 'commute-to-select', 'metro_bus'),
    dailyKm,
    commuteDaysPerWeek,
    communityActions,
    ...readDomToggles(doc)
  };
}

/**
 * Choose the highest-risk profile among checked household members.
 * @param {readonly string[]} checked
 * @returns {string}
 */
function pickHighestRiskProfile(checked) {
  return PROFILE_RISK_ORDER.find((id) => checked.includes(id)) || checked[0] || 'commuter';
}

/**
 * Synchronize default outdoor hours slider value when profile selection changes.
 * @param {Document} doc
 * @param {EventTarget | null} target
 * @param {'en' | 'hi'} lang
 */
export function syncProfileOutdoorHours(doc, target, lang) {
  const range = /** @type {HTMLInputElement | null} */ (doc.getElementById('outdoor-hours-range'));
  const elTarget = /** @type {HTMLInputElement | HTMLSelectElement | null} */ (target);
  if (!range || !elTarget) {
    return;
  }
  if (elTarget.name === 'profiles[]') {
    const checkedNodes = doc.querySelectorAll('input[name="profiles[]"]:checked');
    const checked = Array.from(checkedNodes, (node) => /** @type {HTMLInputElement} */ (node).value);
    const chosen = pickHighestRiskProfile(checked);
    syncProfileSelectOptions(doc, checked, chosen, lang);
    const spec = Object.hasOwn(PROFILE_PARAMS, chosen) ? Reflect.get(PROFILE_PARAMS, chosen) : null;
    range.value = String(spec?.defaultOutdoorHours ?? range.value);
    return;
  }
  if (elTarget.id === 'profile-select' && Object.hasOwn(PROFILE_PARAMS, elTarget.value)) {
    const spec = Reflect.get(PROFILE_PARAMS, elTarget.value);
    range.value = String(spec.defaultOutdoorHours);
  }
}

/**
 * Update `aria-pressed` on button groups matching a selector and data attribute.
 * @param {Document} doc
 * @param {string} selector
 * @param {string} attr
 * @param {string} activeValue
 */
export function syncPressedButtons(doc, selector, attr, activeValue) {
  for (const btn of doc.querySelectorAll(selector)) {
    btn.setAttribute('aria-pressed', btn.getAttribute(attr) === activeValue ? 'true' : 'false');
  }
}

/**
 * Keep keyboard Tab / Shift+Tab navigation trapped within an open dialog.
 * @param {HTMLElement} dialog
 * @param {KeyboardEvent} event
 * @param {Document} doc
 */
function trapDialogFocus(dialog, event, doc) {
  if (event.key !== 'Tab') {
    return;
  }
  const focusables = Array.from(
    dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
  ).filter((node) => {
    const htmlNode = /** @type {HTMLElement} */ (node);
    return !htmlNode.hidden && !htmlNode.hasAttribute('disabled') && !htmlNode.closest('[hidden]');
  });
  if (focusables.length === 0) {
    event.preventDefault();
    return;
  }
  const first = /** @type {HTMLElement} */ (focusables[0]);
  const last = /** @type {HTMLElement} */ (focusables[focusables.length - 1]);
  const active = doc.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Bind Ask VayuMitra dialog open/close, Escape handling, Tab focus trap, focus restoration, and chat submission.
 * @param {Record<string, any>} ctx
 */
export function bindCopilotDialog(ctx) {
  const { doc, refs, signal } = ctx;
  /** @type {HTMLElement | null} */
  let lastTriggerEl = null;
  let focusRestored = false;
  const openBtn = /** @type {HTMLElement | null} */ (doc.getElementById('open-copilot-btn'));
  const closeBtn = doc.getElementById('close-copilot-btn');
  const dialog = refs['copilot-dialog'];

  const restoreFocus = () => {
    if (focusRestored) {
      return;
    }
    focusRestored = true;
    if (typeof dialog?.close !== 'function') {
      toggleBackgroundInert(doc, false);
    }
    if (lastTriggerEl && typeof lastTriggerEl.focus === 'function') {
      lastTriggerEl.focus();
    }
  };

  const closeCopilot = () => {
    setDialogOpen(dialog, false, doc);
    restoreFocus();
  };

  openBtn?.addEventListener('click', () => {
    lastTriggerEl = /** @type {HTMLElement | null} */ (doc.activeElement) || openBtn;
    focusRestored = false;
    setDialogOpen(dialog, true, doc);
    refs['copilot-input']?.focus();
  }, { signal });
  closeBtn?.addEventListener('click', closeCopilot, { signal });
  dialog?.addEventListener('close', restoreFocus, { signal });
  dialog?.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeCopilot();
      return;
    }
    trapDialogFocus(dialog, event, doc);
  }, { signal });
  doc.getElementById('copilot-form')?.addEventListener('submit', (/** @type {Event} */ event) => {
    event.preventDefault();
    if (ctx.destroyed || ctx.chatInFlight) {
      return;
    }
    const input = /** @type {HTMLInputElement | null} */ (refs['copilot-input']);
    const text = input ? input.value.trim() : '';
    if (!input || !text) {
      return;
    }
    input.value = '';
    ctx.onSendChat(text);
  }, { signal });
}

/**
 * Trigger a client-side file download via a temporary object URL.
 * @param {string} filename
 * @param {string} content
 * @param {string} mimeType
 */
function triggerFileDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Copy the WhatsApp action brief to clipboard or reveal the manual fallback textarea.
 * @param {Record<string, any>} refs
 * @param {'en' | 'hi'} lang
 * @returns {Promise<void>}
 */
async function copyWhatsappBrief(refs, lang) {
  const brief = refs['whatsapp-brief-text']?.textContent || '';
  const dict = getStrings(lang);
  try {
    await window.navigator.clipboard.writeText(brief);
    if (refs['copy-status']) {
      refs['copy-status'].textContent = String(dict.copiedDone);
    }
    if (refs['whatsapp-fallback-wrap']) {
      refs['whatsapp-fallback-wrap'].hidden = true;
    }
  } catch {
    // Clipboard permission denied or unsupported in non-HTTPS test env; reveal manual copy box
    if (refs['copy-status']) {
      refs['copy-status'].textContent = String(dict.copyFailed);
    }
    if (refs['whatsapp-fallback-wrap']) {
      refs['whatsapp-fallback-wrap'].hidden = false;
    }
  }
}

/**
 * Bind language switch, 24h table toggle, .ics export, WhatsApp copy, and print sheet buttons.
 * @param {Record<string, any>} ctx
 * @param {(nextLang: 'en' | 'hi') => void} onLangChange
 */
export function bindUtilityActions(ctx, onLangChange) {
  const { doc, refs, state, signal } = ctx;
  for (const langBtn of doc.querySelectorAll('.lang-btn')) {
    langBtn.addEventListener('click', () => {
      const next = langBtn.getAttribute('data-lang') === 'hi' ? 'hi' : 'en';
      if (next !== state.lang) {
        onLangChange(next);
      }
    }, { signal });
  }

  refs['toggle-table-btn']?.addEventListener('click', () => {
    const wrap = refs['pm25-table-wrap'];
    const btn = refs['toggle-table-btn'];
    if (!wrap || !btn) {
      return;
    }
    const next = btn.getAttribute('aria-expanded') !== 'true';
    wrap.hidden = !next;
    btn.setAttribute('aria-expanded', String(next));
    btn.setAttribute('data-i18n', next ? 'hideTableBtn' : 'showTableBtn');
    const dict = getStrings(state.lang);
    btn.textContent = String(next ? dict.hideTableBtn : dict.showTableBtn);
  }, { signal });

  doc.getElementById('download-ics-btn')?.addEventListener('click', () => {
    const ics = buildIcsContent(state.snapshot, state.lang);
    triggerFileDownload(`vayumitra-${getTodayIstKey()}.ics`, ics, 'text/calendar;charset=utf-8');
  }, { signal });

  doc.getElementById('copy-whatsapp-btn')?.addEventListener('click', () => copyWhatsappBrief(refs, state.lang), { signal });
  doc.getElementById('print-sheet-btn')?.addEventListener('click', () => window.print(), { signal });
}

/**
 * Bind household simulator form submit, input events, and change events.
 * @param {Document} doc
 * @param {AbortSignal} signal
 * @param {(event: Event, immediate?: boolean) => void} handler
 */
export function bindSimulatorEvents(doc, signal, handler) {
  const form = doc.getElementById('simulator-form');
  if (!form) {
    return;
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    handler(event, true);
  }, { signal });
  form.addEventListener('input', (event) => {
    const target = /** @type {HTMLInputElement | null} */ (event.target);
    if (target && ['range', 'number', 'text'].includes(target.type)) {
      handler(event, false);
    }
  }, { signal });
  form.addEventListener('change', (event) => {
    const target = /** @type {HTMLInputElement | HTMLSelectElement | null} */ (event.target);
    if (target && (target.type === 'checkbox' || target.tagName === 'SELECT')) {
      handler(event, false);
    }
  }, { signal });
}
