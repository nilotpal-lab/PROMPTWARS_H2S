/**
 * @fileoverview Location search, winter smog presets, local monitor calibration, and GPS geolocation handlers.
 */

import { getStrings } from './i18n.js';
import { clearFieldInvalid, setButtonAriaDisabled, setFieldInvalid } from './ui-controls.js';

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
 * @param {Record<string, any>} dict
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
  ctx.refreshAqiAndPlan(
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
  const cityInput = /** @type {HTMLInputElement | null} */ (refs['city-input'] || doc.getElementById('city-input'));
  doc.getElementById('city-search-form')?.addEventListener('submit', (/** @type {Event} */ event) => {
    event.preventDefault();
    const dict = getStrings(state.lang);
    const cityVal = cityInput?.value.trim() || '';
    if (!isValidCityText(cityVal)) {
      setFieldInvalid(cityInput, 'city-error', refs['city-error'], String(dict.invalidCityError));
      cityInput?.focus();
      return;
    }
    clearFieldInvalid(cityInput, refs['city-error']);
    ctx.refreshAqiAndPlan({ ...state.query, city: cityVal, preset: '', lat: null, lon: null });
  }, { signal });
}

/**
 * Bind winter smog scenario preset buttons.
 * @param {Record<string, any>} ctx
 */
function bindPresetButtons(ctx) {
  const { doc, refs, state, signal } = ctx;
  const cityInput = /** @type {HTMLInputElement | null} */ (refs['city-input'] || doc.getElementById('city-input'));
  for (const btn of doc.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      clearFieldInvalid(cityInput, refs['city-error']);
      const nextPreset = btn.getAttribute('data-preset') || 'delhi-severe';
      ctx.refreshAqiAndPlan(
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
  const calInput = /** @type {HTMLInputElement | null} */ (refs['calibrated-aqi-input'] || doc.getElementById('calibrated-aqi-input'));
  doc.getElementById('calibration-form')?.addEventListener('submit', (/** @type {Event} */ event) => {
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
    ctx.refreshAqiAndPlan({ ...state.query, calibratedAqi: Math.round(raw) }, () => {
      if (refs['clear-calibration-btn']) {
        refs['clear-calibration-btn'].hidden = false;
      }
    });
  }, { signal });

  refs['clear-calibration-btn']?.addEventListener('click', () => {
    clearFieldInvalid(calInput, refs['calibration-error']);
    ctx.refreshAqiAndPlan({ ...state.query, calibratedAqi: null }, () => {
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
export function bindLocationHandlers(ctx) {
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
