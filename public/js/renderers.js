/**
 * @fileoverview Pure DOM renderers (document.createElement + textContent only; zero raw HTML string sinks)
 * importing deterministic recommender directly from ../lib/recommender.js (zero fallback drift).
 */

import {
  GRAP_LABELS,
  INVERSION_LABELS,
  formatVentilationGuidance
} from '../lib/aqi.js';
import { generateDeterministicPlan } from '../lib/recommender.js';
import { formatNumber } from './i18n.js';
import { renderDoseBarSvg, renderHourlyDataTable, renderPm25Chart, svgEl } from './charts.js';
import { el, setText, pickOwnString } from './dom-helpers.js';
import { renderPlanSections } from './plan-renderer.js';
import { renderCopilotPanel } from './copilot-renderer.js';
import { buildIcsContent } from './ics.js';

export { buildIcsContent, generateDeterministicPlan, renderCopilotPanel, renderPlanSections };

const SEVERITY_CLASSES = Object.freeze([
  'severity-good',
  'severity-satisfactory',
  'severity-moderate',
  'severity-poor',
  'severity-very-poor',
  'severity-severe',
  'severity-severe-plus'
]);

const BAND_ICON_PATHS = Object.freeze({
  good: 'M5 13l4 4L19 7',
  satisfactory: 'M12 8v4m0 4h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  moderate: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  poor: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  'very-poor': 'M12 8v5m0 3.5h.01M7.9 2.5h8.2l5.4 5.4v8.2l-5.4 5.4H7.9L2.5 16.1V7.9z',
  severe: 'M12 8v5m0 3.5h.01M7.9 2.5h8.2l5.4 5.4v8.2l-5.4 5.4H7.9L2.5 16.1V7.9z',
  'severe-plus': 'M12 8v5m0 3.5h.01M7.9 2.5h8.2l5.4 5.4v8.2l-5.4 5.4H7.9L2.5 16.1V7.9z'
});

const TOKEN_LABELS = Object.freeze({
  en: {
    confidence: { safe: 'Safe', brief_only: 'Brief flush only', avoid: 'Keep closed' },
    tier: { preset: 'Preset scenario', 'fallback-preset': 'Fallback scenario', 'live-open-meteo': 'Open-Meteo forecast', cpcb: 'CPCB', waqi: 'WAQI' }
  },
  hi: {
    confidence: { safe: 'सुरक्षित', brief_only: 'केवल संक्षिप्त हवा', avoid: 'बंद रखें' },
    tier: { preset: 'मानक परिदृश्य', 'fallback-preset': 'सुरक्षित मानक', 'live-open-meteo': 'Open-Meteo पूर्वानुमान', cpcb: 'CPCB', waqi: 'WAQI' }
  }
});

/**
 * Build the inline severity icon SVG using the shared `svgEl` helper.
 * @param {string} band
 * @returns {SVGElement}
 */
function createSeverityIconSvg(band) {
  const svg = svgEl('svg', {
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true'
  });
  const path = pickOwnString(BAND_ICON_PATHS, band, BAND_ICON_PATHS.moderate);
  svg.append(svgEl('path', { d: path }));
  return svg;
}

/**
 * Collect DOM element references by ID once at boot or test setup.
 * @param {Document} doc
 * @returns {Record<string, any>}
 */
export function collectDomRefs(doc) {
  const ids = [
    'status-banner', 'fire-alert-banner', 'fire-alert-body', 'inversion-banner', 'inversion-body',
    'hero-source-tier', 'hero-location-city', 'hero-band-badge', 'hero-band-icon', 'hero-band-text',
    'hero-naqi', 'hero-pm25', 'hero-pm10', 'hero-no2', 'hero-co', 'calibration-status', 'data-attribution',
    'vent-confidence-badge', 'vent-window-label', 'vent-window-detail', 'peak-window-label',
    'tomorrow-window-row', 'tomorrow-window-label',
    'diurnal-swing-badge', 'what-changed-summary', 'hero-pbl', 'hero-wind', 'hero-vc',
    'pm25-chart-svg', 'pm25-table-body', 'pm25-table-wrap', 'toggle-table-btn',
    'sim-dose-value', 'sim-reduced-value', 'sim-indoor-value', 'infant-mask-warning',
    'room-volume-range', 'room-volume-display', 'outdoor-hours-range', 'outdoor-hours-display', 'cadr-gate-badge',
    'daily-km-input', 'daily-km-error', 'commute-days-input', 'commute-days-error',
    'city-input', 'city-error', 'gps-locate-btn', 'calibrated-aqi-input', 'calibration-error', 'clear-calibration-btn',
    'plan-source-badge', 'plan-headline', 'medical-red-flag-banner', 'red-flag-guidance', 'red-flag-signs',
    'routine-anchors', 'profile-guidance-list', 'iaq-hacks-container', 'myth-busters-list',
    'swap-co2-value', 'swap-pm25-value', 'community-multipliers-body',
    'whatsapp-brief-text', 'copy-status', 'whatsapp-fallback-wrap', 'whatsapp-fallback-input',
    'dose-summary-line', 'dose-bar-svg', 'cig-value', 'cig-disclaimer', 'box-cin-value', 'box-meta-line',
    'math-details-body', 'print-sheet-title', 'print-sheet-summary', 'print-sheet-anchors', 'print-sheet-safety',
    'copilot-dialog', 'copilot-grounded-meta', 'copilot-quick-chips', 'copilot-messages', 'copilot-status',
    'copilot-input', 'copilot-send-btn', 'simulator-live', 'footer-attribution'
  ];
  /** @type {Record<string, any>} */
  const refs = {};
  for (const id of ids) {
    refs[id] = doc.getElementById(id);
  }
  return refs;
}

/**
 * Localize telemetry source tier string with optional cached suffix.
 * @param {string} sourceTier
 * @param {boolean} stale
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function localizeSourceTier(sourceTier, stale, lang) {
  const tokens = TOKEN_LABELS[lang === 'hi' ? 'hi' : 'en'].tier;
  const parts = String(sourceTier || 'preset')
    .split('+')
    .map((p) => pickOwnString(tokens, p, p));
  const base = parts.join(' + ');
  if (!stale) {
    return base;
  }
  return lang === 'hi' ? `${base} (कैश्ड)` : `${base} (cached)`;
}

/**
 * Format attribution entries into a middle-dot separated display string.
 * @param {unknown} attribution
 * @returns {string}
 */
function formatAttributionList(attribution) {
  if (Array.isArray(attribution)) {
    return attribution.map((item) => (typeof item === 'string' ? item : item?.name || '')).filter(Boolean).join(' · ');
  }
  return typeof attribution === 'string' ? attribution : 'Open-Meteo CAMS · CPCB NAQI';
}

/**
 * Format local monitor calibration note below the hero readout.
 * @param {Record<string, any> | null | undefined} cal
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function formatCalibrationNote(cal, lang) {
  if (!cal || !cal.applied) {
    return lang === 'hi'
      ? 'मानक पूर्वानुमान (नज़दीकी मॉनिटर मिलाने के लिए ऊपर NAQI दर्ज करें)'
      : 'Forecast baseline (enter nearby monitor NAQI above to calibrate)';
  }
  const obs = formatNumber(Number(cal.observedPm25), lang, 1);
  const k0 = formatNumber(Number(cal.k0), lang, 2);
  return lang === 'hi'
    ? `कैलिब्रेटेड (${cal.source}): स्थानीय PM2.5 ${obs} µg/m³ · गुणांक k₀ = ${k0}`
    : `Calibrated (${cal.source}): observed PM2.5 ${obs} µg/m³ · factor k₀ = ${k0}`;
}

/**
 * Format localized daytime ventilation window guidance via shared `lib/aqi.js` helper.
 * @param {Record<string, any>} win
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function formatVentDetail(win, lang) {
  const safeLang = lang === 'hi' ? 'hi' : 'en';
  if (safeLang === 'hi' && win.guidanceHi) {
    return win.guidanceHi;
  }
  if (safeLang === 'en' && win.guidanceEn) {
    return win.guidanceEn;
  }
  return formatVentilationGuidance(win, safeLang);
}

/**
 * Render upwind stubble-fire alert banner when active.
 * @param {Record<string, HTMLElement | null>} refs
 * @param {Record<string, any>} snapshot
 * @param {boolean} isHi
 */
function renderFireAlert(refs, snapshot, isHi) {
  const banner = refs['fire-alert-banner'];
  if (!banner) {
    return;
  }
  const fire = snapshot.regionalContext?.fireAlert;
  const active = Boolean(fire && fire.active);
  banner.hidden = !active;
  if (!active) {
    return;
  }
  const msg = isHi ? fire.messageHi : fire.messageEn;
  setText(refs['fire-alert-body'], msg || `${formatNumber(fire.fireCount, isHi ? 'hi' : 'en')} active fires detected across ${fire.region}`);
}

/**
 * Render winter thermal inversion trapping banner using shared `INVERSION_LABELS`.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} cur
 * @param {'en' | 'hi'} lang
 */
function renderInversionAlert(refs, cur, lang) {
  const banner = refs['inversion-banner'];
  if (!banner) {
    return;
  }
  const safeLang = lang === 'hi' ? 'hi' : 'en';
  const isHi = safeLang === 'hi';
  banner.hidden = false;
  const riskKey = String(cur.inversionRisk || 'Moderate');
  const riskEntry = Object.hasOwn(INVERSION_LABELS, riskKey)
    ? Reflect.get(INVERSION_LABELS, riskKey)
    : INVERSION_LABELS.Moderate;
  const risk = riskEntry[safeLang];
  const pbl = formatNumber(Math.round(Number(cur.pblMeters) || 0), lang);
  const wind = formatNumber(Number(cur.windSpeed10mMs || 0), lang, 1);
  const vc = formatNumber(Math.round(Number(cur.ventilationCoefficient) || 0), lang);
  const body = isHi
    ? `इन्वर्ज़न जोखिम: ${risk} (मिश्रण ऊँचाई ${pbl} मी × हवा ${wind} मी/से = ${vc} m²/s)`
    : `Inversion trapping risk: ${risk} (mixing height ${pbl} m × wind ${wind} m/s = ${vc} m²/s)`;
  setText(refs['inversion-body'], body);
}

/**
 * Update the hero NAQI severity badge icon, class, category, and GRAP stage.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} cur
 * @param {'en' | 'hi'} lang
 */
function updateSeverityBadge(refs, cur, lang) {
  const badge = refs['hero-band-badge'];
  if (!badge) {
    return;
  }
  for (const cls of SEVERITY_CLASSES) {
    badge.classList.remove(cls);
  }
  const band = cur.band || 'moderate';
  badge.classList.add(`severity-${band}`);
  if (refs['hero-band-icon']) {
    refs['hero-band-icon'].replaceChildren(createSeverityIconSvg(band));
  }
  const safeLang = lang === 'hi' ? 'hi' : 'en';
  const cat = safeLang === 'hi' ? cur.categoryHi || cur.category : cur.category;
  const grapMap = GRAP_LABELS[safeLang];
  const stage = cur.grapStage ? pickOwnString(grapMap, String(cur.grapStage), String(cur.grapStage)) : null;
  setText(refs['hero-band-text'], stage ? `${cat} · ${stage}` : cat);
}

/**
 * Render hero city title, NAQI value, pollutant breakdown, calibration note, and attributions.
 * @param {Record<string, HTMLElement | null>} refs
 * @param {Record<string, any>} snapshot
 * @param {Record<string, any>} cur
 * @param {'en' | 'hi'} lang
 */
function renderHeroMetrics(refs, snapshot, cur, lang) {
  setText(refs['hero-source-tier'], localizeSourceTier(snapshot.sourceTier, Boolean(snapshot.stale), lang));
  setText(refs['hero-location-city'], snapshot.location?.city || 'Delhi');
  updateSeverityBadge(refs, cur, lang);

  setText(refs['hero-naqi'], formatNumber(Math.round(Number(cur.naqi) || 0), lang));
  setText(refs['hero-pm25'], `${formatNumber(Math.round(Number(cur.pm25) || 0), lang)} µg/m³`);
  setText(refs['hero-pm10'], `${formatNumber(Math.round(Number(cur.pm10) || 0), lang)} µg/m³`);
  setText(refs['hero-no2'], `${formatNumber(Math.round(Number(cur.no2) || 0), lang)} µg/m³`);
  setText(refs['hero-co'], `${formatNumber(Number(cur.coMgM3 || 0), lang, 2)} mg/m³`);
  setText(refs['calibration-status'], formatCalibrationNote(snapshot.calibration, lang));

  const attrText = formatAttributionList(snapshot.attribution);
  setText(refs['data-attribution'], attrText);
  setText(refs['footer-attribution'], attrText);
}

/**
 * Render tomorrow's airing slot row when provided by multi-day forecast.
 * @param {Record<string, HTMLElement | null>} refs
 * @param {Record<string, any> | null | undefined} tomorrow
 * @param {Record<string, string>} confTokens
 * @param {'en' | 'hi'} lang
 */
function renderTomorrowWindowRow(refs, tomorrow, confTokens, lang) {
  const tomorrowRow = refs['tomorrow-window-row'];
  if (!tomorrowRow) {
    return;
  }
  const hasTomorrow = Boolean(tomorrow && tomorrow.label);
  tomorrowRow.hidden = !hasTomorrow;
  if (!tomorrow || !hasTomorrow) {
    setText(refs['tomorrow-window-label'], '—');
    return;
  }
  const tomAvg = formatNumber(Math.round(Number(tomorrow.avgPm25) || 0), lang);
  const tomConf = pickOwnString(confTokens, String(tomorrow.confidence || ''), '');
  const suffix = tomConf ? ` · ${tomConf}` : '';
  setText(refs['tomorrow-window-label'], `${tomorrow.label} (~${tomAvg} µg/m³${suffix})`);
}

/**
 * Render the Best Daytime Ventilation Window KPI card.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 */
function renderVentCard(refs, snapshot, lang) {
  const win = snapshot.ventilationWindow || {};
  const peak = snapshot.peakSmogWindow || {};
  const confTokens = TOKEN_LABELS[lang === 'hi' ? 'hi' : 'en'].confidence;

  setText(refs['vent-window-label'], win.label || '13:00–15:00 IST');
  setText(refs['vent-confidence-badge'], pickOwnString(confTokens, String(win.confidence || ''), String(win.confidence || 'brief_only')));
  setText(refs['vent-window-detail'], formatVentDetail(win, lang));

  const peakPm = formatNumber(Math.round(Number(peak.maxPm25) || 0), lang);
  setText(refs['peak-window-label'], `${peak.label || '20:00–22:00 IST'} (${peakPm} µg/m³)`);
  renderTomorrowWindowRow(refs, snapshot.tomorrowWindow, confTokens, lang);
}

/**
 * Render the What Changed Today KPI card with diurnal swing and PBL/wind/VC metrics.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} snapshot
 * @param {Record<string, any>} cur
 * @param {'en' | 'hi'} lang
 */
function renderChangedCard(refs, snapshot, cur, lang) {
  const changed = snapshot.whatChangedToday || {};
  const isHi = lang === 'hi';
  const ratio = formatNumber(Number(changed.peakToMiddayRatio || 1), lang, 1);
  setText(refs['diurnal-swing-badge'], `${ratio}×`);
  setText(refs['what-changed-summary'], (isHi ? changed.summaryHi : changed.summaryEn) || '');
  setText(refs['hero-pbl'], `${formatNumber(Math.round(Number(cur.pblMeters) || 0), lang)} ${isHi ? 'मी' : 'm'}`);
  setText(refs['hero-wind'], `${formatNumber(Number(cur.windSpeed10mMs || 0), lang, 1)} ${isHi ? 'मी/से' : 'm/s'}`);
  setText(refs['hero-vc'], `${formatNumber(Math.round(Number(cur.ventilationCoefficient) || 0), lang)} m²/s`);
}

/**
 * Render location, telemetry KPIs, alerts, 24h chart, and synchronized table.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 */
export function renderLocationAndTelemetry(refs, snapshot, lang) {
  if (!snapshot) {
    return;
  }
  const cur = snapshot.current || {};
  const isHi = lang === 'hi';
  renderHeroMetrics(refs, snapshot, cur, lang);
  renderVentCard(refs, snapshot, lang);
  renderChangedCard(refs, snapshot, cur, lang);
  renderFireAlert(refs, snapshot, isHi);
  renderInversionAlert(refs, cur, lang);
  renderPm25Chart(refs['pm25-chart-svg'], snapshot, lang);
  renderHourlyDataTable(refs['pm25-table-body'], snapshot, lang);
}

/**
 * Format the room-size CADR adequacy badge text beneath the room volume slider.
 * @param {Record<string, any> | null | undefined} box
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function formatCadrGateText(box, lang) {
  const isHi = lang === 'hi';
  if (!box) {
    return '';
  }
  const ach = formatNumber(Number(box.purifierAch), lang, 1);
  const map = {
    inactive: isHi ? 'फ़िल्टर बंद (0 ACH)' : 'Purifier off (0 ACH)',
    optimal: isHi ? `कमरे के आकार के अनुकूल (${ach} ACH ≥ 4)` : `Good match for room (${ach} ACH ≥ 4.0)`,
    undersized: isHi ? `कमरे के लिए क्षमता थोड़ी कम (${ach} ACH)` : `Slightly undersized for room (${ach} ACH < 4.0)`,
    oversized_room: isHi ? `कमरा बहुत बड़ा है (${ach} ACH < 2)` : `Room too large for this filter (${ach} ACH < 2.0)`
  };
  return pickOwnString(map, String(box.roomSizeGate || ''), '');
}

/**
 * Format localized room volume and approximate square-footage label.
 * @param {number} vol
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function formatRoomVolumeLabel(vol, lang) {
  const isHi = lang === 'hi';
  const vNum = Number(vol) || 36;
  const approxSqFt = Math.round(vNum * 3.65);
  if (vNum === 36) {
    return isHi ? '36 m³ (~11×12 फीट कमरा)' : '36 m³ (~11×12 ft room)';
  }
  return isHi ? `${formatNumber(vNum, lang)} m³ (~${formatNumber(approxSqFt, lang)} वर्ग फुट)` : `${formatNumber(vNum, lang)} m³ (~${formatNumber(approxSqFt, lang)} sq ft)`;
}

/**
 * Populate the RWA / neighbourhood scale multiplier table rows.
 * @param {HTMLElement | null} tbody
 * @param {readonly Record<string, any>[] | undefined} multipliers
 * @param {'en' | 'hi'} lang
 */
function renderMultipliersTable(tbody, multipliers, lang) {
  if (!tbody || !Array.isArray(multipliers)) {
    return;
  }
  const rows = multipliers.map((row) => {
    const tr = el('tr');
    tr.append(
      el('td', null, formatNumber(row.households, lang)),
      el('td', null, formatNumber(row.co2eSavedKgPerWeek, lang, 1)),
      el('td', null, formatNumber(row.pm25AvoidedGPerWeek, lang, 1))
    );
    return tr;
  });
  tbody.replaceChildren(...rows);
}

/**
 * Render the expandable Show-the-Math equations and unit transparency notes.
 * @param {HTMLElement | null} container
 * @param {Record<string, any> | null | undefined} impact
 * @param {Record<string, any> | null | undefined} snapshot
 * @param {'en' | 'hi'} lang
 */
function renderMathBody(container, impact, snapshot, lang) {
  if (!container || !impact) {
    return;
  }
  const isHi = lang === 'hi';
  const cur = snapshot?.current || {};
  const box = impact.indoorBox || {};
  const dose = impact.dose || {};
  const lines = isHi
    ? [
        `1. इनडोर बॉक्स मॉडल: C_in = (0.75 × ACH × C_out + G/V) / (ACH + 0.35 + CADR/V) = ${formatNumber(box.cInUgM3, lang, 1)} µg/m³ (I/O = ${formatNumber(box.indoorOutdoorRatio, lang, 2)})।`,
        `2. फेफड़ों की खुराक: बाहर (${formatNumber(dose.commuteOutdoor, lang)} µg) + रसोई/इनडोर स्रोत (${formatNumber(dose.cookingIndoor, lang)} µg) + आधार इनडोर (${formatNumber(dose.baselineIndoor, lang)} µg) = ${formatNumber(dose.totalMitigatedUg, lang)} µg/दिन।`,
        `3. वयस्क सिगरेट समतुल्य: औसत 24h सांद्रता ÷ 22 µg/m³ = ${formatNumber(impact.adultCigaretteEquivalent, lang, 1)} सिगरेट/दिन (केवल वयस्क मानक; शिशु के लिए लागू नहीं)।`,
        `4. CO रूपांतरण व मिश्रण: CPCB CO को µg/m³ से ÷1000 कर mg/m³ (${formatNumber(Number(cur.coMgM3), lang, 2)} mg/m³) में बदला जाता है; गति = ${formatNumber(Number(cur.ventilationCoefficient), lang)} m²/s।`,
        '5. प्रति-घंटा NAQI अनुमान: प्रति-घंटा Open-Meteo CAMS मॉडल मानों को तात्कालिक गंभीरता अनुमान के रूप में 24-घंटे CPCB NAQI मानकों पर मैप किया जाता है।'
      ]
    : [
        `1. Steady-state indoor box: C_in = (0.75 × ACH × C_out + G/V) / (ACH + 0.35 + CADR/V) = ${formatNumber(box.cInUgM3, lang, 1)} µg/m³ (I/O ratio = ${formatNumber(box.indoorOutdoorRatio, lang, 2)}).`,
        `2. Segmented dose (10 µg rounded): Outdoor (${formatNumber(dose.commuteOutdoor, lang)} µg) + Cooking/Sources (${formatNumber(dose.cookingIndoor, lang)} µg) + Baseline Indoor (${formatNumber(dose.baselineIndoor, lang)} µg) = ${formatNumber(dose.totalMitigatedUg, lang)} µg/day vs ${formatNumber(dose.totalBaselineUg, lang)} µg unmitigated.`,
        `3. Berkeley Earth adult equivalence: Effective 24h concentration ÷ 22 µg/m³ = ${formatNumber(impact.adultCigaretteEquivalent, lang, 1)} cig/day (never divided by infant lung volume).`,
        `4. Unit & mixing checks: Open-Meteo CO µg/m³ ÷ 1000 = ${formatNumber(Number(cur.coMgM3), lang, 2)} mg/m³; Air Clearing Speed = ${formatNumber(Number(cur.pblMeters), lang)} m × ${formatNumber(Number(cur.windSpeed10mMs), lang, 1)} m/s = ${formatNumber(Number(cur.ventilationCoefficient), lang)} m²/s.`,
        '5. Hourly NAQI estimate: Hourly modeled Open-Meteo CAMS concentrations are mapped onto 24-hour CPCB NAQI breakpoints as a real-time hourly severity estimate.'
      ];
  container.replaceChildren(...lines.map((line) => el('p', null, line)));
}

/**
 * Render the Impact & Math panel dose bar, cigarette equivalence, indoor box card, and equations.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} impact
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 */
function renderDoseAndBoxCards(refs, impact, snapshot, lang) {
  const isHi = lang === 'hi';
  const dose = impact.dose || {};
  const box = impact.indoorBox || {};

  const doseSummary = isHi
    ? `दैनिक भार ${formatNumber(dose.totalMitigatedUg, lang)} µg/दिन बनाम बिना सुरक्षा ${formatNumber(dose.totalBaselineUg, lang)} µg/दिन (${formatNumber(dose.percentReduced, lang)}% कमी)`
    : `Daily inhaled dose: ${formatNumber(dose.totalMitigatedUg, lang)} µg/day vs ${formatNumber(dose.totalBaselineUg, lang)} µg/day unmitigated (${formatNumber(dose.percentReduced, lang)}% reduction)`;
  setText(refs['dose-summary-line'], doseSummary);
  renderDoseBarSvg(refs['dose-bar-svg'], impact, lang);

  setText(refs['cig-value'], isHi ? `${formatNumber(impact.adultCigaretteEquivalent, lang, 1)} सिगरेट / दिन` : `${formatNumber(impact.adultCigaretteEquivalent, lang, 1)} cig / day`);
  setText(refs['cig-disclaimer'], isHi
    ? `वयस्क जोखिम मानक (22 µg/m³ = 1 सिगरेट/दिन; बिना सुरक्षा ${formatNumber(impact.baselineAdultCigaretteEquivalent, lang, 1)}/दिन)। शिशुओं के लिए उपयोग न करें।`
    : `Berkeley Earth adult risk (22 µg/m³ = 1 cig/day; baseline ${formatNumber(impact.baselineAdultCigaretteEquivalent, lang, 1)}/day). Never divided by infant lung volume.`);
  setText(refs['box-cin-value'], `${formatNumber(box.cInUgM3, lang, 1)} µg/m³`);
  setText(refs['box-meta-line'], isHi
    ? `बाहरी स्तर ${formatNumber(box.cOutUgM3, lang, 1)} µg/m³ · I/O अनुपात ${formatNumber(box.indoorOutdoorRatio, lang, 2)} · अनुमानित CO₂ ${formatNumber(box.estimatedCo2Ppm, lang)} ppm`
    : `Outdoor ${formatNumber(box.cOutUgM3, lang, 1)} µg/m³ · I/O ratio ${formatNumber(box.indoorOutdoorRatio, lang, 2)} · Est. CO₂ ${formatNumber(box.estimatedCo2Ppm, lang)} ppm`);
  renderMathBody(refs['math-details-body'], impact, snapshot, lang);
}

/**
 * Show or hide the infant mask safety warning banner when infant profile is active.
 * @param {Record<string, HTMLElement | null>} refs
 * @param {Record<string, any>} impact
 * @param {Record<string, any>} household
 */
function updateInfantSafetyVisibility(refs, impact, household) {
  const banner = refs['infant-mask-warning'];
  if (!banner) {
    return;
  }
  const hasInfant = Boolean(impact.mask?.blockedForInfant) || Boolean(household.profiles?.includes('infant'));
  banner.hidden = !hasInfant;
}

/**
 * Format the avoided dose percentage and microgram reduction KPI text.
 * @param {Record<string, any>} dose
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function formatReducedDoseText(dose, lang) {
  const reducedPct = Number(dose.percentReduced) || 0;
  const pctStr = reducedPct > 0 ? `-${formatNumber(reducedPct, lang)}%` : `${formatNumber(0, lang)}%`;
  return `${pctStr} (${formatNumber(dose.avoidedUg, lang)} µg)`;
}

/**
 * Render 0ms instant simulator KPIs, slider aria-valuetext, infant safety rule, CADR gate, and math disclosures.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} impact
 * @param {Record<string, any>} household
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 */
export function renderSimulatorReadout(refs, impact, household, snapshot, lang) {
  if (!impact) {
    return;
  }
  const isHi = lang === 'hi';
  const dose = impact.dose || {};
  const box = impact.indoorBox || {};
  const roomText = formatRoomVolumeLabel(Number(household.roomVolumeM3) || 36, lang);
  const hoursFormatted = formatNumber(Number(household.outdoorHours), lang, 1);

  setText(refs['sim-dose-value'], `${formatNumber(dose.totalMitigatedUg, lang)} ${isHi ? 'µg/दिन' : 'µg/day'}`);
  setText(refs['sim-reduced-value'], formatReducedDoseText(dose, lang));
  setText(refs['sim-indoor-value'], `${formatNumber(box.cInUgM3, lang, 1)} µg/m³ (${formatNumber(box.indoorOutdoorRatio, lang, 2)}×)`);
  setText(refs['room-volume-display'], roomText);
  setText(refs['outdoor-hours-display'], `${hoursFormatted} ${isHi ? 'घंटे' : 'h'}`);
  setText(refs['cadr-gate-badge'], formatCadrGateText(impact.indoorBox, lang));

  if (refs['room-volume-range']) {
    refs['room-volume-range'].setAttribute('aria-valuenow', String(household.roomVolumeM3));
    refs['room-volume-range'].setAttribute('aria-valuetext', roomText);
  }
  if (refs['outdoor-hours-range']) {
    refs['outdoor-hours-range'].setAttribute('aria-valuenow', String(household.outdoorHours));
    refs['outdoor-hours-range'].setAttribute(
      'aria-valuetext',
      `${hoursFormatted} ${isHi ? 'घंटे प्रतिदिन' : 'hours per day'}`
    );
  }

  updateInfantSafetyVisibility(refs, impact, household);
  setText(refs['swap-co2-value'], `${formatNumber(impact.co2eSavedKgPerWeek, lang, 1)} ${isHi ? 'kg/सप्ताह' : 'kg/wk'}`);
  setText(refs['swap-pm25-value'], `${formatNumber(impact.pm25AvoidedGPerWeek, lang, 1)} ${isHi ? 'g/सप्ताह' : 'g/wk'}`);
  renderMultipliersTable(refs['community-multipliers-body'], impact.communityMultipliers, lang);
  renderDoseAndBoxCards(refs, impact, snapshot, lang);
}
