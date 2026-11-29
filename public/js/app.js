/**
 * @fileoverview VayuMitra frontend orchestration: 0ms deterministic boot + async /api/plan sync,
 * section-scoped rendering, GPS geolocation, accessible form validation, AbortController API/DOM lifecycle,
 * APG roving-tabindex tabs, native <dialog> copilot with inert fallback, bilingual i18n toggle, .ics download, and WhatsApp brief copy.
 */

import { clamp } from '../lib/aqi.js';
import { applyStaticI18n, formatNumber, getStrings, syncProfileSelectOptions } from './i18n.js';
import {
  PROFILE_PARAMS,
  PROFILE_RISK_ORDER,
  buildPlanRequestPayload,
  computeImpactMirror,
  createInitialState,
  getTodayIstKey,
  saveChecklist,
  saveLang
} from './state.js';
import { fetchActionPlan, fetchAqiSnapshot, isAbortError, postChatMessage } from './api.js';
import {
  buildIcsContent,
  collectDomRefs,
  generateDeterministicPlan,
  renderCopilotPanel,
  renderLocationAndTelemetry,
  renderPlanSections,
  renderSimulatorReadout
} from './renderers.js';

const TAB_ORDER = ['routine', 'iaq', 'swaps', 'impact'];

/**
 * Toggle the `inert` state on top-level page landmarks when using non-showModal dialog fallback.
 * @param {Document | null} doc
 * @param {boolean} inert
 */
function toggleBackgroundInert(doc, inert) {
  if (!doc) {
    return;
  }
  for (const selector of ['header', 'main', 'footer']) {
    const landmark = doc.querySelector(selector);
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
 * @param {HTMLDialogElement | HTMLElement | null} dialog
 * @param {boolean} open
 * @param {Document | null} [doc]
 */
function setDialogOpen(dialog, open, doc = null) {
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
function activateTab(doc, targetId, moveFocus = false) {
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
  const map = {
    ArrowRight: (currentIdx + 1) % TAB_ORDER.length,
    ArrowLeft: (currentIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length,
    Home: 0,
    End: TAB_ORDER.length - 1
  };
  return Object.hasOwn(map, key) ? map[key] : -1;
}

/**
 * Bind WAI-ARIA APG keyboard navigation (ArrowLeft, ArrowRight, Home, End) and clicks on tablist.
 * @param {Document} doc
 * @param {AbortSignal} signal
 * @param {(tabId: string) => void} [onSelect]
 */
function bindTabs(doc, signal, onSelect) {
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
function updateSelectedCheckboxStyles(doc) {
  for (const box of doc.querySelectorAll('.chip-check input, .toggle-row input')) {
    box.parentElement?.classList.toggle('is-selected', box.checked);
  }
}

/**
 * Mark an input as invalid, link it to an inline alert element, and display the error message.
 * @param {HTMLElement | null} inputEl
 * @param {string} describedById
 * @param {HTMLElement | null} errorEl
 * @param {string} msg
 */
function setFieldInvalid(inputEl, describedById, errorEl, msg) {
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
function clearFieldInvalid(inputEl, errorEl) {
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
 * @param {HTMLElement | null} btn
 * @param {boolean} disabled
 */
function setButtonAriaDisabled(btn, disabled) {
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
  const raw = doc.getElementById(id)?.value;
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
  const inputEl = doc.getElementById(inputId);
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
 * Read the four indoor smoke and ventilation habit checkboxes from the DOM.
 * @param {Document} doc
 * @returns {{ noExhaustTadka: boolean, indoorIncenseOrCoil: boolean, dryJhaduSweeping: boolean, sealed24hNoFlush: boolean }}
 */
function readDomToggles(doc) {
  return {
    noExhaustTadka: Boolean(doc.getElementById('toggle-tadka')?.checked),
    indoorIncenseOrCoil: Boolean(doc.getElementById('toggle-incense')?.checked),
    dryJhaduSweeping: Boolean(doc.getElementById('toggle-jhadu')?.checked),
    sealed24hNoFlush: Boolean(doc.getElementById('toggle-sealed')?.checked)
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
  const el = doc.getElementById(id);
  return el && el.value ? el.value : fallback;
}

/**
 * Read checked household profiles, restoring `commuter` fallback when all are unchecked.
 * @param {Document} doc
 * @returns {{ profile: string, profiles: string[] }}
 */
function readProfileSelection(doc) {
  const checked = Array.from(doc.querySelectorAll('input[name="profiles"]:checked')).map((el) => el.value);
  if (checked.length === 0) {
    const fallbackBox = doc.querySelector('input[name="profiles"][value="commuter"]');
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
 * @param {Record<string, unknown>} currentHousehold
 * @param {'en' | 'hi'} lang
 * @returns {Record<string, unknown>}
 */
function readHouseholdFromDom(doc, currentHousehold, lang) {
  const dict = getStrings(lang);
  const { profile, profiles } = readProfileSelection(doc);
  const communityActions = Array.from(doc.querySelectorAll('input[name="communityActions"]:checked')).map((el) => el.value);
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

  return {
    ...currentHousehold,
    profile,
    profiles,
    maskType: readSelectVal(doc, 'mask-select', 'n95'),
    purifierMode: readSelectVal(doc, 'purifier-select', 'none'),
    roomVolumeM3: readNumField(doc, 'room-volume-range', 10, 500) ?? 36,
    outdoorHours: readNumField(doc, 'outdoor-hours-range', 0, 16) ?? PROFILE_PARAMS[profile].defaultOutdoorHours,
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
function syncProfileOutdoorHours(doc, target, lang) {
  const range = doc.getElementById('outdoor-hours-range');
  if (!range) {
    return;
  }
  if (target?.name === 'profiles') {
    const checked = Array.from(doc.querySelectorAll('input[name="profiles"]:checked')).map((el) => el.value);
    const chosen = pickHighestRiskProfile(checked);
    syncProfileSelectOptions(doc, checked, chosen, lang);
    range.value = String(PROFILE_PARAMS[chosen]?.defaultOutdoorHours ?? range.value);
    return;
  }
  if (target?.id === 'profile-select' && PROFILE_PARAMS[target.value]) {
    range.value = String(PROFILE_PARAMS[target.value].defaultOutdoorHours);
  }
}

/**
 * Update `aria-pressed` on button groups matching a selector and data attribute.
 * @param {Document} doc
 * @param {string} selector
 * @param {string} attr
 * @param {string} activeValue
 */
function syncPressedButtons(doc, selector, attr, activeValue) {
  for (const btn of doc.querySelectorAll(selector)) {
    btn.setAttribute('aria-pressed', btn.getAttribute(attr) === activeValue ? 'true' : 'false');
  }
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
 * Validate that a city search query has at least 2 characters with alphanumeric or Devanagari content.
 * @param {string} cityVal
 * @returns {boolean}
 */
function isValidCityText(cityVal) {
  return cityVal.length >= 2 && /[a-zA-Z\u0900-\u097F0-9]/.test(cityVal);
}

/**
 * Map a GeolocationPositionError code to a localized status message.
 * @param {{ code?: number } | null | undefined} geoErr
 * @param {Record<string, unknown>} dict
 * @returns {string}
 */
function mapGeolocationErrorMessage(geoErr, dict) {
  if (geoErr?.code === 1) {
    return String(dict.gpsDenied);
  }
  if (geoErr?.code === 3) {
    return String(dict.gpsTimeout);
  }
  return String(dict.gpsUnavailable);
}

/**
 * Process a successful browser geolocation fix and fetch coordinate telemetry.
 * @param {GeolocationPosition} pos
 * @param {Record<string, any>} ctx
 */
function handleGpsPosition(pos, ctx) {
  const { refs, state, setStatus } = ctx;
  const lat = Number(pos?.coords?.latitude);
  const lon = Number(pos?.coords?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    setStatus(String(getStrings(state.lang).gpsUnavailable), true);
    return;
  }
  clearFieldInvalid(refs['city-input'], refs['city-error']);
  refreshAqiAndPlan(
    ctx,
    { ...state.query, city: '', preset: '', lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) },
    () => {
      if (refs['city-input']) {
        refs['city-input'].value = '';
      }
    }
  );
}

/**
 * Bind GPS geolocation button with `aria-disabled` + in-flight guard to preserve focus.
 * @param {Record<string, any>} ctx
 */
function bindGpsButton(ctx) {
  const { doc, refs, state, signal, setStatus } = ctx;
  const gpsBtn = refs['gps-locate-btn'] || doc.getElementById('gps-locate-btn');
  let gpsInFlight = false;

  gpsBtn?.addEventListener('click', () => {
    if (ctx.destroyed || gpsInFlight || gpsBtn.getAttribute('aria-disabled') === 'true') {
      return;
    }
    const dict = getStrings(state.lang);
    const geo = window.navigator?.geolocation;
    if (!geo || typeof geo.getCurrentPosition !== 'function') {
      setStatus(String(dict.gpsUnsupported), true);
      return;
    }
    gpsInFlight = true;
    setButtonAriaDisabled(gpsBtn, true);
    setStatus(String(dict.gpsLocating), false);
    geo.getCurrentPosition(
      (pos) => {
        gpsInFlight = false;
        setButtonAriaDisabled(gpsBtn, false);
        if (!ctx.destroyed) {
          handleGpsPosition(pos, ctx);
        }
      },
      (geoErr) => {
        gpsInFlight = false;
        setButtonAriaDisabled(gpsBtn, false);
        if (!ctx.destroyed) {
          setStatus(mapGeolocationErrorMessage(geoErr, getStrings(state.lang)), true);
        }
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
    );
  }, { signal });
}

/**
 * Bind city search form submission and inline `#city-error` validation.
 * @param {Record<string, any>} ctx
 */
function bindCitySearchForm(ctx) {
  const { doc, refs, state, signal } = ctx;
  const cityInput = refs['city-input'] || doc.getElementById('city-input');
  doc.getElementById('city-search-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const dict = getStrings(state.lang);
    const cityVal = cityInput?.value.trim() || '';
    if (!isValidCityText(cityVal)) {
      setFieldInvalid(cityInput, 'city-error', refs['city-error'], String(dict.invalidCityError));
      cityInput?.focus();
      return;
    }
    clearFieldInvalid(cityInput, refs['city-error']);
    refreshAqiAndPlan(ctx, { ...state.query, city: cityVal, preset: '', lat: null, lon: null });
  }, { signal });
}

/**
 * Bind winter smog scenario preset buttons.
 * @param {Record<string, any>} ctx
 */
function bindPresetButtons(ctx) {
  const { doc, refs, state, signal } = ctx;
  const cityInput = refs['city-input'] || doc.getElementById('city-input');
  for (const btn of doc.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      clearFieldInvalid(cityInput, refs['city-error']);
      const nextPreset = btn.getAttribute('data-preset') || 'delhi-severe';
      refreshAqiAndPlan(
        ctx,
        { ...state.query, preset: nextPreset, city: '', lat: null, lon: null },
        () => {
          if (cityInput) {
            cityInput.value = '';
          }
        }
      );
    }, { signal });
  }
}

/**
 * Bind local monitor calibration apply and reset actions with inline `#calibration-error` validation.
 * @param {Record<string, any>} ctx
 */
function bindCalibrationForm(ctx) {
  const { doc, refs, state, signal } = ctx;
  const calInput = refs['calibrated-aqi-input'] || doc.getElementById('calibrated-aqi-input');
  doc.getElementById('calibration-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const dict = getStrings(state.lang);
    const rawStr = calInput?.value.trim() || '';
    const raw = Number(rawStr);
    if (!rawStr || !Number.isFinite(raw) || raw < 1 || raw > 999) {
      setFieldInvalid(calInput, 'calibration-error', refs['calibration-error'], String(dict.invalidCalibrationError));
      calInput?.focus();
      return;
    }
    clearFieldInvalid(calInput, refs['calibration-error']);
    refreshAqiAndPlan(ctx, { ...state.query, calibratedAqi: Math.round(raw) }, () => {
      if (refs['clear-calibration-btn']) {
        refs['clear-calibration-btn'].hidden = false;
      }
    });
  }, { signal });

  refs['clear-calibration-btn']?.addEventListener('click', () => {
    clearFieldInvalid(calInput, refs['calibration-error']);
    refreshAqiAndPlan(ctx, { ...state.query, calibratedAqi: null }, () => {
      if (calInput) {
        calInput.value = '';
      }
      if (refs['clear-calibration-btn']) {
        refs['clear-calibration-btn'].hidden = true;
      }
    });
  }, { signal });
}

/**
 * Bind city search, presets, calibration, GPS button, and input clear handlers.
 * @param {Record<string, any>} ctx
 */
function bindLocationHandlers(ctx) {
  const { doc, refs, state, signal, setStatus } = ctx;
  const cityInput = refs['city-input'] || doc.getElementById('city-input');
  const calInput = refs['calibrated-aqi-input'] || doc.getElementById('calibrated-aqi-input');
  const clearBannerError = () => {
    if (refs['status-banner']?.classList.contains('status-error')) {
      setStatus(state.snapshot?.stale ? String(getStrings(state.lang).staleNotice) : '', false);
    }
  };

  cityInput?.addEventListener('input', () => {
    clearFieldInvalid(cityInput, refs['city-error']);
    clearBannerError();
  }, { signal });
  calInput?.addEventListener('input', () => {
    clearFieldInvalid(calInput, refs['calibration-error']);
    clearBannerError();
  }, { signal });

  bindCitySearchForm(ctx);
  bindPresetButtons(ctx);
  bindCalibrationForm(ctx);
  bindGpsButton(ctx);
}

/**
 * Bind Ask VayuMitra dialog open/close, Escape handling, focus restoration, and chat submission.
 * @param {Record<string, any>} ctx
 */
function bindCopilotDialog(ctx) {
  const { doc, refs, signal } = ctx;
  let lastTriggerEl = null;
  const openBtn = doc.getElementById('open-copilot-btn');
  const closeBtn = doc.getElementById('close-copilot-btn');
  const dialog = refs['copilot-dialog'];

  const restoreFocus = () => {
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
    lastTriggerEl = doc.activeElement || openBtn;
    setDialogOpen(dialog, true, doc);
    refs['copilot-input']?.focus();
  }, { signal });
  closeBtn?.addEventListener('click', closeCopilot, { signal });
  dialog?.addEventListener('close', restoreFocus, { signal });
  dialog?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeCopilot();
    }
  }, { signal });
  doc.getElementById('copilot-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (ctx.destroyed || ctx.chatInFlight) {
      return;
    }
    const input = refs['copilot-input'];
    const text = input ? input.value.trim() : '';
    if (!text) {
      return;
    }
    input.value = '';
    sendChatPrompt(ctx, text);
  }, { signal });
}

/**
 * Copy the WhatsApp action brief to clipboard or reveal the manual fallback textarea.
 * @param {Record<string, HTMLElement | null>} refs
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
  } catch (_err) {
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
function bindUtilityActions(ctx, onLangChange) {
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
 * Update copilot loading indicators using `aria-disabled` to preserve keyboard focus.
 * @param {Record<string, HTMLElement | null>} refs
 * @param {boolean} loading
 * @param {'en' | 'hi'} lang
 * @param {Document | null} [doc]
 */
function setCopilotLoading(refs, loading, lang, doc = null) {
  const msgBox = refs['copilot-messages'];
  const sendBtn = refs['copilot-send-btn'];
  const statusEl = refs['copilot-status'];
  if (msgBox) {
    msgBox.setAttribute('aria-busy', loading ? 'true' : 'false');
  }
  setButtonAriaDisabled(sendBtn, loading);
  const chipScope = doc || refs['copilot-quick-chips'];
  if (chipScope) {
    for (const chip of chipScope.querySelectorAll('.quick-chip-btn')) {
      setButtonAriaDisabled(chip, loading);
    }
  }
  if (statusEl) {
    statusEl.textContent = loading ? String(getStrings(lang).sendingStatus) : '';
  }
}

/**
 * Format grounded metadata line beneath an assistant chat bubble.
 * @param {Record<string, any>} data
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function buildChatMeta(data, lang) {
  if (!data?.citedMetrics) {
    return String(data?.source || 'fallback');
  }
  const naqi = formatNumber(Number(data.citedMetrics.naqi), lang);
  const srcLabel = data.source === 'gemini' ? getStrings(lang).sourceGemini : getStrings(lang).sourceFallback;
  return `NAQI ${naqi} · ${data.citedMetrics.ventilationWindow} · ${srcLabel}`;
}

/**
 * Bind household simulator form submit prevention, input events, and change events.
 * @param {Document} doc
 * @param {AbortSignal} signal
 * @param {(event: Event) => void} handler
 */
function bindSimulatorEvents(doc, signal, handler) {
  const form = doc.getElementById('simulator-form');
  if (!form) {
    return;
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
  }, { signal });
  form.addEventListener('input', (event) => {
    if (['range', 'number', 'text'].includes(event.target?.type)) {
      handler(event);
    }
  }, { signal });
  form.addEventListener('change', (event) => {
    if (event.target?.type === 'checkbox' || event.target?.tagName === 'SELECT') {
      handler(event);
    }
  }, { signal });
}

/**
 * Clear transient copy, copilot, and status notices after a language switch.
 * @param {Record<string, HTMLElement | null>} refs
 * @param {Record<string, any>} state
 * @param {(msg: string, isError?: boolean) => void} setStatus
 */
function clearTransientNotices(refs, state, setStatus) {
  if (refs['copy-status']) {
    refs['copy-status'].textContent = '';
  }
  if (refs['copilot-status']) {
    refs['copilot-status'].textContent = '';
  }
  setStatus(state.snapshot?.stale ? String(getStrings(state.lang).staleNotice) : '', false);
}

/**
 * Determine whether an incoming /api/plan snapshot reflects newer telemetry than current state.
 * @param {Record<string, any>} currentSnap
 * @param {Record<string, any>} planSnap
 * @returns {boolean}
 */
function shouldAdoptPlanSnapshot(currentSnap, planSnap) {
  if (!planSnap?.current || (planSnap.stale && !currentSnap?.stale)) {
    return false;
  }
  const prev = currentSnap?.current || {};
  const next = planSnap.current;
  return next.istHour !== prev.istHour || next.naqi !== prev.naqi || next.pm25 !== prev.pm25;
}

/**
 * Generate a deterministic fallback action plan for the current client state.
 * @param {Record<string, any>} state
 * @returns {Record<string, any>}
 */
function buildDeterministicPlanForState(state) {
  return generateDeterministicPlan({
    snapshot: state.snapshot,
    impact: state.impact,
    ...state.household,
    lang: state.lang
  });
}

/**
 * Render telemetry cards, charts, and active preset button state.
 * @param {Record<string, any>} ctx
 */
function renderTelemetrySection(ctx) {
  const { doc, refs, state } = ctx;
  const activePreset = state.query.city || Number.isFinite(state.query.lat) ? '' : state.query.preset;
  syncPressedButtons(doc, '[data-preset]', 'data-preset', activePreset);
  renderLocationAndTelemetry(refs, state.snapshot, state.lang);
}

/**
 * Render household simulator controls and impact readout.
 * @param {Record<string, any>} ctx
 */
function renderSimulatorSection(ctx) {
  const { doc, refs, state } = ctx;
  syncProfileSelectOptions(doc, state.household.profiles, state.household.profile, state.lang);
  updateSelectedCheckboxStyles(doc);
  renderSimulatorReadout(refs, state.impact, state.household, state.snapshot, state.lang);
}

/**
 * Render action plan panels, checklist anchors, and copilot panel.
 * @param {Record<string, any>} ctx
 */
function renderPlanAndCopilot(ctx) {
  renderPlanSections(ctx.refs, ctx.state, ctx.toggleChecklist, ctx.signal);
  renderCopilotPanel(ctx.refs, ctx.state.chatHistory, ctx.state.snapshot, ctx.state.lang, ctx.onSendChat, ctx.signal);
}

/**
 * Perform a full localized UI render across static labels, telemetry, simulator, plan, and copilot.
 * @param {Record<string, any>} ctx
 */
function renderEverything(ctx) {
  applyStaticI18n(ctx.doc, ctx.state.lang);
  syncPressedButtons(ctx.doc, '.lang-btn', 'data-lang', ctx.state.lang);
  renderTelemetrySection(ctx);
  renderSimulatorSection(ctx);
  renderPlanAndCopilot(ctx);
}

/**
 * Apply a successful /api/plan payload to state and re-render affected sections.
 * @param {Record<string, any>} ctx
 * @param {Record<string, any>} res
 * @param {Record<string, unknown>} dict
 */
function applySyncPlanSuccess(ctx, res, dict) {
  const { refs, state, setStatus } = ctx;
  if (shouldAdoptPlanSnapshot(state.snapshot, res?.snapshot)) {
    state.snapshot = res.snapshot;
    state.impact = computeImpactMirror(res.snapshot.current.pm25, state.household);
    renderTelemetrySection(ctx);
    renderSimulatorSection(ctx);
    renderCopilotPanel(refs, state.chatHistory, state.snapshot, state.lang, ctx.onSendChat, ctx.signal);
  }
  if (res?.plan) {
    state.plan = res.plan;
    state.planSource = res.source === 'gemini' ? 'gemini' : 'fallback';
  }
  if (state.planSource !== 'error-fallback' && refs['status-banner']?.classList.contains('status-error')) {
    setStatus(state.snapshot?.stale ? String(dict.staleNotice) : '', false);
  }
  renderPlanSections(refs, state, ctx.toggleChecklist, ctx.signal);
}

/**
 * Synchronize the server action plan and handle offline fallback errors gracefully.
 * @param {Record<string, any>} ctx
 * @returns {Promise<void>}
 */
async function syncServerPlan(ctx) {
  if (ctx.destroyed) {
    return;
  }
  const { state, refs, setStatus } = ctx;
  const dict = getStrings(state.lang);
  try {
    const res = await fetchActionPlan(buildPlanRequestPayload(state));
    if (!ctx.destroyed) {
      applySyncPlanSuccess(ctx, res, dict);
    }
  } catch (err) {
    if (!ctx.destroyed && !isAbortError(err)) {
      state.plan = buildDeterministicPlanForState(state);
      state.planSource = 'error-fallback';
      setStatus(`${dict.planFallbackError}${err.message}`, true);
      renderPlanSections(refs, state, ctx.toggleChecklist, ctx.signal);
    }
  }
}

/**
 * Apply a freshly fetched telemetry snapshot to client state and re-render affected sections.
 * @param {Record<string, any>} ctx
 * @param {Record<string, any> | null | undefined} snap
 * @param {Record<string, unknown>} pendingQuery
 * @param {(() => void) | null} onSuccess
 */
function applyLoadedSnapshot(ctx, snap, pendingQuery, onSuccess) {
  const { refs, state, setStatus } = ctx;
  const dict = getStrings(state.lang);
  if (snap?.current) {
    state.query = { ...pendingQuery };
    ctx.lastValidQuery = { ...pendingQuery };
    onSuccess?.();
    state.snapshot = snap;
    state.impact = computeImpactMirror(snap.current.pm25, state.household);
    state.plan = buildDeterministicPlanForState(state);
    state.planSource = 'fallback';
  }
  clearFieldInvalid(refs['city-input'], refs['city-error']);
  setStatus(snap?.stale ? String(dict.staleNotice) : '', false);
  renderTelemetrySection(ctx);
  renderSimulatorSection(ctx);
  renderPlanAndCopilot(ctx);
}

/**
 * Roll back query and surface inline 404 or status-banner error after failed telemetry fetch.
 * @param {Record<string, any>} ctx
 * @param {any} err
 */
function handleRefreshError(ctx, err) {
  const { refs, state, setStatus } = ctx;
  const dict = getStrings(state.lang);
  state.query = { ...ctx.lastValidQuery };
  if (err.status === 404 || err.code === 'CITY_NOT_FOUND') {
    setFieldInvalid(refs['city-input'], 'city-error', refs['city-error'], String(dict.cityNotFoundError));
    setStatus(String(dict.cityNotFoundError), true);
    return;
  }
  setStatus(`${dict.errorPrefix}${err.message}`, true);
}

/**
 * Fetch fresh /api/aqi telemetry for a query, recompute local impact, and sync the action plan.
 * @param {Record<string, any>} ctx
 * @param {Record<string, unknown>} [pendingQuery]
 * @param {(() => void) | null} [onSuccess]
 * @returns {Promise<void>}
 */
async function refreshAqiAndPlan(ctx, pendingQuery = ctx.state.query, onSuccess = null) {
  if (ctx.destroyed) {
    return;
  }
  const { state, setStatus } = ctx;
  window.clearTimeout(ctx.planDebounceTimer);
  setStatus(String(getStrings(state.lang).loadingStatus), false);
  try {
    const snap = await fetchAqiSnapshot({ ...pendingQuery, lang: state.lang });
    if (ctx.destroyed) {
      return;
    }
    applyLoadedSnapshot(ctx, snap, pendingQuery, onSuccess);
    await syncServerPlan(ctx);
  } catch (err) {
    if (ctx.destroyed || isAbortError(err)) {
      return;
    }
    handleRefreshError(ctx, err);
  }
}

/**
 * Submit a user message or quick chip question to /api/chat while guarding against duplicate in-flight clicks.
 * @param {Record<string, any>} ctx
 * @param {string} text
 * @returns {Promise<void>}
 */
async function sendChatPrompt(ctx, text) {
  const { doc, refs, state } = ctx;
  const trimmed = String(text || '').trim().slice(0, 500);
  if (ctx.destroyed || ctx.chatInFlight || !trimmed) {
    return;
  }
  const historySlice = state.chatHistory.slice(-6).map((m) => ({ role: m.role, text: m.text }));
  const pendingList = [...state.chatHistory, { role: 'user', text: trimmed }];
  ctx.chatInFlight = true;
  setCopilotLoading(refs, true, state.lang, doc);
  renderCopilotPanel(refs, pendingList, state.snapshot, state.lang, ctx.onSendChat, ctx.signal);

  try {
    const data = await postChatMessage({ message: trimmed, history: historySlice, lang: state.lang, context: buildPlanRequestPayload(state) });
    if (ctx.destroyed) {
      return;
    }
    state.chatHistory.push({ role: 'user', text: trimmed }, {
      role: 'assistant',
      text: data.reply,
      meta: buildChatMeta(data, state.lang),
      safetyNotice: data.safetyNotice
    });
    ctx.chatInFlight = false;
    setCopilotLoading(refs, false, state.lang, doc);
    renderCopilotPanel(refs, state.chatHistory, state.snapshot, state.lang, ctx.onSendChat, ctx.signal);
  } catch (err) {
    if (ctx.destroyed || isAbortError(err)) {
      return;
    }
    ctx.chatInFlight = false;
    setCopilotLoading(refs, false, state.lang, doc);
    if (refs['copilot-status']) {
      refs['copilot-status'].textContent = `${getStrings(state.lang).copilotErrorPrefix}${err.message}`;
    }
    renderCopilotPanel(refs, state.chatHistory, state.snapshot, state.lang, ctx.onSendChat, ctx.signal);
  }
}

/**
 * Announce updated simulator dose in the polite screen-reader live region.
 * @param {Record<string, any>} ctx
 */
function announceSimulatorLive(ctx) {
  const { refs, state } = ctx;
  if (ctx.destroyed || !refs['simulator-live']) {
    return;
  }
  const d = state.impact.dose;
  refs['simulator-live'].textContent = state.lang === 'hi'
    ? `दैनिक भार ${formatNumber(d.totalMitigatedUg, 'hi')} µg/दिन (${formatNumber(d.percentReduced, 'hi')}% कमी)`
    : `Updated dose ${formatNumber(d.totalMitigatedUg, 'en')} µg/day (${formatNumber(d.percentReduced, 'en')}% reduction)`;
}

/**
 * Handle instant 0ms simulator recalculation and debounced server plan sync.
 * @param {Record<string, any>} ctx
 * @param {Event} event
 */
function handleSimulatorChange(ctx, event) {
  const { doc, refs, state } = ctx;
  syncProfileOutdoorHours(doc, event.target, state.lang);
  state.household = readHouseholdFromDom(doc, state.household, state.lang);
  state.impact = computeImpactMirror(state.snapshot.current?.pm25 ?? 180, state.household);
  state.plan = buildDeterministicPlanForState(state);
  state.planSource = 'fallback';
  renderSimulatorSection(ctx);
  renderPlanSections(refs, state, ctx.toggleChecklist, ctx.signal);

  window.clearTimeout(ctx.liveAnnounceTimer);
  ctx.liveAnnounceTimer = window.setTimeout(() => announceSimulatorLive(ctx), 350);

  window.clearTimeout(ctx.planDebounceTimer);
  ctx.planDebounceTimer = window.setTimeout(() => syncServerPlan(ctx), 220);
}

/**
 * Create the mutable application controller context shared across event handlers.
 * @param {Document} doc
 * @param {AbortSignal} signal
 * @returns {Record<string, any>}
 */
function createAppContext(doc, signal) {
  const state = createInitialState();
  state.plan = buildDeterministicPlanForState(state);
  const refs = collectDomRefs(doc);
  const ctx = {
    doc,
    refs,
    state,
    signal,
    lastValidQuery: { ...state.query },
    planDebounceTimer: null,
    liveAnnounceTimer: null,
    destroyed: false,
    chatInFlight: false,
    setStatus: (msg, isError = false) => {
      const banner = refs['status-banner'];
      if (!banner) {
        return;
      }
      banner.textContent = msg;
      banner.classList.toggle('status-error', Boolean(isError && msg));
    },
    toggleChecklist: (anchorId, checked) => {
      state.checklist[anchorId] = checked;
      saveChecklist(getTodayIstKey(), state.checklist);
    },
    onSendChat: (text) => sendChatPrompt(ctx, text)
  };
  return ctx;
}

/**
 * Bind all UI event controllers using the provided AbortController context.
 * @param {Record<string, any>} ctx
 */
function bindAllControllers(ctx) {
  const { doc, refs, state, signal, setStatus } = ctx;
  bindTabs(doc, signal, (tabId) => {
    state.activeTab = tabId;
  });
  bindSimulatorEvents(doc, signal, (event) => handleSimulatorChange(ctx, event));
  bindLocationHandlers(ctx);
  bindCopilotDialog(ctx);
  bindUtilityActions(ctx, (nextLang) => {
    state.lang = nextLang;
    saveLang(nextLang);
    clearTransientNotices(refs, state, setStatus);
    renderEverything(ctx);
    syncServerPlan(ctx);
  });
}

/**
 * Initialize VayuMitra application controllers and listeners on the provided Document.
 * @param {Document} [doc]
 * @returns {{ state: Record<string, unknown>, refreshAll: (pendingQuery?: Record<string, unknown>, onSuccess?: (() => void) | null) => Promise<void>, syncPlan: () => Promise<void>, destroy: () => void }}
 */
export function initApp(doc = document) {
  const AbortCtrl = doc.defaultView?.AbortController || AbortController;
  const controller = new AbortCtrl();
  const ctx = createAppContext(doc, controller.signal);
  bindAllControllers(ctx);
  renderEverything(ctx);

  const destroy = () => {
    ctx.destroyed = true;
    controller.abort();
    window.clearTimeout(ctx.planDebounceTimer);
    window.clearTimeout(ctx.liveAnnounceTimer);
    toggleBackgroundInert(doc, false);
  };

  return {
    state: ctx.state,
    refreshAll: (pendingQuery, onSuccess) => refreshAqiAndPlan(ctx, pendingQuery, onSuccess),
    syncPlan: () => syncServerPlan(ctx),
    destroy
  };
}

if (typeof window !== 'undefined' && !window.__VAYUMITRA_MANUAL_INIT__) {
  const start = () => {
    const app = initApp(document);
    app.syncPlan();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
}
