/**
 * @fileoverview Isomorphic CPCB NAQI engine, US EPA inverse calibration,
 * Planetary Boundary Layer (PBL) ventilation physics, diurnal calibration,
 * daytime ventilation window detection, and curated Indian winter smog presets.
 */

/**
 * @typedef {'Good' | 'Satisfactory' | 'Moderately Polluted' | 'Poor' | 'Very Poor' | 'Severe'} NaqiCategory
 * @typedef {'good' | 'satisfactory' | 'moderate' | 'poor' | 'very-poor' | 'severe' | 'severe-plus'} NaqiBand
 * @typedef {'High' | 'Moderate' | 'Low'} InversionRiskLevel
 * @typedef {'safe' | 'brief_only' | 'avoid'} VentilationConfidence
 * @typedef {{
 *   naqi: number,
 *   category: NaqiCategory | string,
 *   categoryHi: string,
 *   band: NaqiBand | string,
 *   grapStage: string | null,
 *   impactEn: string,
 *   impactHi: string
 * }} NaqiClassification
 * @typedef {NaqiClassification & {
 *   dominantPollutant: string,
 *   subIndices: Record<string, number | null>,
 *   coMgM3: number | null
 * }} NaqiResult
 * @typedef {{
 *   ventilationCoefficient: number | null,
 *   inversionRisk: InversionRiskLevel,
 *   pblMeters: number | null,
 *   windSpeed10mMs: number | null
 * }} InversionRiskResult
 * @typedef {{
 *   startHour: number,
 *   endHour: number,
 *   label: string,
 *   avgPm25: number,
 *   confidence: VentilationConfidence,
 *   isDaytime: boolean
 * }} VentilationWindow
 * @typedef {{
 *   startHour: number,
 *   endHour: number,
 *   label: string,
 *   avgPm25: number,
 *   maxPm25: number
 * }} PeakSmogWindow
 */

/**
 * UTC+05:30 Indian Standard Time offset in milliseconds (5.5 hours).
 */
export const IST_OFFSET_MS = 19800000;

/**
 * Localized CAQM GRAP stage badges in English and Hindi.
 */
export const GRAP_LABELS = Object.freeze({
  en: Object.freeze({
    'Stage I': 'Stage I',
    'Stage II': 'Stage II',
    'Stage III': 'Stage III',
    'Stage IV (Severe+)': 'Stage IV (Severe+)'
  }),
  hi: Object.freeze({
    'Stage I': 'चरण I',
    'Stage II': 'चरण II',
    'Stage III': 'चरण III',
    'Stage IV (Severe+)': 'चरण IV (अति गंभीर)'
  })
});

/**
 * Localized daytime ventilation confidence descriptions in English and Hindi.
 */
export const CONFIDENCE_LABELS = Object.freeze({
  safe: Object.freeze({ en: 'safe for ventilation', hi: 'हवा बदलने के लिए सुरक्षित' }),
  brief_only: Object.freeze({ en: 'brief 15–20 min CO2 flush only', hi: 'केवल 15–20 मिनट CO2 निकालने हेतु' }),
  avoid: Object.freeze({ en: 'high smog — keep flush under 5 min', hi: 'अधिक धुंध — केवल 5 मिनट हवा बदलें' })
});

/**
 * Localized atmospheric inversion risk levels in English and Hindi.
 */
export const INVERSION_LABELS = Object.freeze({
  High: Object.freeze({ en: 'High', hi: 'उच्च' }),
  Moderate: Object.freeze({ en: 'Moderate', hi: 'मध्यम' }),
  Low: Object.freeze({ en: 'Low', hi: 'कम' })
});

/** @typedef {readonly number[]} BreakpointSegment */

/** @type {Readonly<Record<string, readonly BreakpointSegment[]>>} */
const CPCB_BREAKPOINTS = Object.freeze({
  pm25: Object.freeze([
    [0, 30, 0, 50],
    [30, 60, 50, 100],
    [60, 90, 100, 200],
    [90, 120, 200, 300],
    [120, 250, 300, 400],
    [250, 380, 400, 500]
  ]),
  pm10: Object.freeze([
    [0, 50, 0, 50],
    [50, 100, 50, 100],
    [100, 250, 100, 200],
    [250, 350, 200, 300],
    [350, 430, 300, 400],
    [430, 510, 400, 500]
  ]),
  no2: Object.freeze([
    [0, 40, 0, 50],
    [40, 80, 50, 100],
    [80, 180, 100, 200],
    [180, 280, 200, 300],
    [280, 400, 300, 400],
    [400, 520, 400, 500]
  ]),
  so2: Object.freeze([
    [0, 40, 0, 50],
    [40, 80, 50, 100],
    [80, 380, 100, 200],
    [380, 800, 200, 300],
    [800, 1600, 300, 400],
    [1600, 2400, 400, 500]
  ]),
  o3: Object.freeze([
    [0, 50, 0, 50],
    [50, 100, 50, 100],
    [100, 168, 100, 200],
    [168, 208, 200, 300],
    [208, 748, 300, 400],
    [748, 1288, 400, 500]
  ]),
  co: Object.freeze([
    [0, 1.0, 0, 50],
    [1.0, 2.0, 50, 100],
    [2.0, 10.0, 100, 200],
    [10.0, 17.0, 200, 300],
    [17.0, 34.0, 300, 400],
    [34.0, 51.0, 400, 500]
  ])
});

/** @type {readonly BreakpointSegment[]} */
const US_EPA_PM25_BREAKPOINTS = Object.freeze([
  [0, 50, 0, 12.0],
  [50, 100, 12.0, 35.4],
  [100, 150, 35.4, 55.4],
  [150, 200, 55.4, 150.4],
  [200, 300, 150.4, 250.4],
  [300, 400, 250.4, 350.4],
  [400, 500, 350.4, 500.4]
]);

/** @type {readonly (readonly [number, number, number, number])[]} */
const CPCB_PM25_INVERSE_BREAKPOINTS = Object.freeze(
  CPCB_BREAKPOINTS.pm25.map(
    ([cLo, cHi, iLo, iHi]) => /** @type {readonly [number, number, number, number]} */ (Object.freeze([iLo, iHi, cLo, cHi]))
  )
);

/**
 * Daytime (09:00-18:00 IST) PM2.5 thresholds (ug/m3) governing safe and brief-only flush windows.
 */
export const DAYTIME_VENTILATION_PM25_LIMITS = Object.freeze({
  SAFE_MAX: 90,
  BRIEF_MAX: 200
});

const POLLUTANT_LABELS = Object.freeze({
  pm25: 'PM2.5',
  pm10: 'PM10',
  no2: 'NO2',
  so2: 'SO2',
  o3: 'O3',
  co: 'CO'
});

const CPCB_CATEGORIES = Object.freeze([
  {
    max: 50,
    category: 'Good',
    categoryHi: 'अच्छा',
    band: 'good',
    impactEn: 'Minimal impact; ideal for outdoor movement and ventilation.',
    impactHi: 'न्यूनतम प्रभाव; बाहर जाने और खिड़कियाँ खोलने के लिए सुरक्षित।'
  },
  {
    max: 100,
    category: 'Satisfactory',
    categoryHi: 'संतोषजनक',
    band: 'satisfactory',
    impactEn: 'Minor breathing discomfort possible for unusually sensitive people.',
    impactHi: 'अत्यधिक संवेदनशील लोगों को हल्की सांस की असुविधा हो सकती है।'
  },
  {
    max: 200,
    category: 'Moderately Polluted',
    categoryHi: 'मध्यम प्रदूषित',
    band: 'moderate',
    impactEn: 'Breathing discomfort for people with asthma, lung, or heart conditions.',
    impactHi: 'दमा, फेफड़ों या हृदय रोग वाले लोगों को सांस लेने में तकलीफ हो सकती है।'
  },
  {
    max: 300,
    category: 'Poor',
    categoryHi: 'खराब',
    band: 'poor',
    impactEn: 'Breathing discomfort to most people on prolonged exposure.',
    impactHi: 'लंबे समय तक बाहर रहने पर अधिकांश लोगों को सांस में तकलीफ।'
  },
  {
    max: 400,
    category: 'Very Poor',
    categoryHi: 'बहुत खराब',
    band: 'very-poor',
    impactEn: 'Respiratory illness risk on prolonged exposure; limit strenuous outdoor activity.',
    impactHi: 'लंबे संपर्क से श्वसन रोग का खतरा; भारी बाहरी गतिविधि सीमित करें।'
  },
  {
    max: Infinity,
    category: 'Severe',
    categoryHi: 'गंभीर',
    band: 'severe',
    impactEn: 'Affects healthy people and seriously impacts those with existing conditions.',
    impactHi: 'स्वस्थ लोगों पर भी असर और रोगियों के लिए गंभीर जोखिम।'
  }
]);

const RUSH_HOURS = new Set([8, 9, 19, 20, 21]);

/**
 * Clamp a numeric value within [min, max].
 * @param {number} val
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

/**
 * Normalize any finite numeric hour onto the 0..23 24-hour clock.
 * @param {number} hour
 * @returns {number}
 */
export function normalizeHour24(hour) {
  const truncated = Math.trunc(Number(hour));
  if (!Number.isFinite(truncated)) {
    return 0;
  }
  const mod = ((truncated % 24) + 24) % 24;
  return mod === 0 ? 0 : mod;
}

/**
 * Format localized bilingual guidance for a daytime ventilation window.
 * @param {Partial<VentilationWindow> | null | undefined} win
 * @param {'en' | 'hi'} [lang='en']
 * @returns {string}
 */
export function formatVentilationGuidance(win, lang = 'en') {
  const safeWin = win && typeof win === 'object' ? win : {};
  const label = typeof safeWin.label === 'string' && safeWin.label ? safeWin.label : '13:00–15:00 IST';
  const avgPm25 = Math.round(Number(safeWin.avgPm25) || 0);
  /** @type {Record<string, { en: string, hi: string }>} */
  const byConfidence = {
    safe: {
      en: `Open opposite windows 20–30 min during ${label} (${avgPm25} µg/m³); safe slot for brief elderly walk.`,
      hi: `${label} (${avgPm25} µg/m³) के दौरान 20–30 मिनट खिड़कियां खोलें; बुज़ुर्गों की हल्की सैर संभव।`
    },
    brief_only: {
      en: `Brief 15–20 min cross-flush only during ${label} (${avgPm25} µg/m³) to purge indoor CO2; skip outdoor elderly exercise.`,
      hi: `CO2 निकालने के लिए केवल ${label} (${avgPm25} µg/m³) में 15–20 मिनट हवा चलाएं; बुज़ुर्ग घर के अंदर टहलें।`
    },
    avoid: {
      en: `Outdoor PM2.5 stays >${DAYTIME_VENTILATION_PM25_LIMITS.BRIEF_MAX} µg/m³ (${label}, avg ${avgPm25} µg/m³): limit flush to 5 min post-cooking and keep purifier on High.`,
      hi: `बाहर PM2.5 >${DAYTIME_VENTILATION_PM25_LIMITS.BRIEF_MAX} µg/m³ है (${label}, औसत ${avgPm25} µg/m³): केवल खाना बनने के बाद 5 मिनट हवा बदलें और प्यूरीफायर तेज़ रखें।`
    }
  };
  const confKey = typeof safeWin.confidence === 'string' && Object.hasOwn(byConfidence, safeWin.confidence)
    ? safeWin.confidence
    : 'brief_only';
  const entry = byConfidence[confKey];
  return lang === 'hi' ? entry.hi : entry.en;
}

/**
 * Return finite non-negative number or null.
 * @param {unknown} value
 * @returns {number | null}
 */
function toNonNegFinite(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

/**
 * Return first non-null non-negative finite candidate value.
 * @param {...unknown} candidates
 * @returns {number | null}
 */
function firstValidNumber(...candidates) {
  for (const val of candidates) {
    const parsed = toNonNegFinite(val);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

/**
 * Interpolate a value against continuous piecewise breakpoints.
 * Values above the highest breakpoint extrapolate along the top segment, optionally capped by maxOutput.
 * @param {number} conc
 * @param {readonly BreakpointSegment[]} table
 * @param {number} [maxOutput]
 * @returns {number}
 */
function interpolatePiecewise(conc, table, maxOutput = 999) {
  const safeConc = Math.max(0, conc);
  for (const [bLo, bHi, iLo, iHi] of table) {
    if (safeConc <= bHi) {
      const ratio = (safeConc - bLo) / (bHi - bLo);
      return iLo + ratio * (iHi - iLo);
    }
  }
  const [bLo, bHi, iLo, iHi] = table[table.length - 1];
  const slope = (iHi - iLo) / (bHi - bLo);
  const extrapolated = iHi + (safeConc - bHi) * slope;
  return Number.isFinite(maxOutput) ? Math.min(maxOutput, extrapolated) : extrapolated;
}

/**
 * Resolve CO concentration in mg/m3 from explicit unit fields.
 * Converts Open-Meteo carbon_monoxide (ug/m3) via coMgM3 = coUgM3 / 1000.
 * @param {Record<string, unknown>} pollutants
 * @returns {number | null}
 */
function extractCoMgM3(pollutants) {
  const mg = toNonNegFinite(pollutants.coMgM3);
  if (mg !== null) {
    return mg;
  }
  const ug = firstValidNumber(pollutants.coUgM3, pollutants.carbon_monoxide);
  if (ug !== null) {
    return ug / 1000;
  }
  const coDirect = toNonNegFinite(pollutants.co);
  if (coDirect === null) {
    return null;
  }
  return pollutants.coUnit === 'ug/m3' ? coDirect / 1000 : coDirect;
}

/**
 * Resolve CAQM GRAP stage badge for a rounded NAQI score.
 * @param {number} roundedNaqi
 * @returns {string | null}
 */
function resolveGrapStage(roundedNaqi) {
  if (roundedNaqi > 450) {
    return 'Stage IV (Severe+)';
  }
  if (roundedNaqi >= 401) {
    return 'Stage III';
  }
  if (roundedNaqi >= 301) {
    return 'Stage II';
  }
  if (roundedNaqi >= 201) {
    return 'Stage I';
  }
  return null;
}

/**
 * Classify a NAQI score into official CPCB category + CAQM GRAP Stage badge.
 * @param {number} naqi
 * @returns {{
 *   naqi: number,
 *   category: string,
 *   categoryHi: string,
 *   band: string,
 *   grapStage: string | null,
 *   impactEn: string,
 *   impactHi: string
 * }}
 */
export function classifyNaqi(naqi) {
  const safeValue = Number.isFinite(naqi) ? Math.max(0, Math.round(naqi)) : 0;
  const match = CPCB_CATEGORIES.find((entry) => safeValue <= entry.max) ?? CPCB_CATEGORIES[5];
  const grapStage = resolveGrapStage(safeValue);
  const band = grapStage === 'Stage IV (Severe+)' ? 'severe-plus' : match.band;
  return {
    naqi: safeValue,
    category: match.category,
    categoryHi: match.categoryHi,
    band,
    grapStage,
    impactEn: match.impactEn,
    impactHi: match.impactHi
  };
}

/**
 * Normalize pollutant field aliases into a canonical CPCB unit object.
 * @param {Record<string, unknown>} safe
 * @param {number | null} coMgM3
 * @returns {Record<string, number | null>}
 */
function normalizePollutantMap(safe, coMgM3) {
  return {
    pm25: firstValidNumber(safe.pm25, safe.pm2_5),
    pm10: toNonNegFinite(safe.pm10),
    no2: firstValidNumber(safe.no2, safe.nitrogen_dioxide),
    so2: firstValidNumber(safe.so2, safe.sulphur_dioxide),
    o3: firstValidNumber(safe.o3, safe.ozone),
    co: coMgM3
  };
}

/**
 * Compute CPCB National Air Quality Index (NAQI) from pollutant concentrations.
 * CO input is expected in ug/m3 (Open-Meteo standard) unless `coMgM3` is explicitly passed.
 * @param {Record<string, unknown>} [pollutants]
 * @returns {NaqiResult}
 */
export function computeNaqi(pollutants = {}) {
  const safe = pollutants && typeof pollutants === 'object' ? pollutants : {};
  const coMgM3 = extractCoMgM3(safe);
  const inputs = normalizePollutantMap(safe, coMgM3);
  /** @type {Record<string, number | null>} */
  const subIndices = { pm25: null, pm10: null, no2: null, so2: null, o3: null, co: null };
  let maxIndex = -1;
  let dominantKey = 'pm25';

  for (const [key, conc] of Object.entries(inputs)) {
    if (conc === null || !Object.hasOwn(CPCB_BREAKPOINTS, key)) {
      continue;
    }
    const table = Reflect.get(CPCB_BREAKPOINTS, key);
    const sub = Math.round(interpolatePiecewise(conc, table));
    subIndices[key] = sub;
    if (sub > maxIndex) {
      maxIndex = sub;
      dominantKey = key;
    }
  }

  const roundedCo = coMgM3 === null ? null : Number(coMgM3.toFixed(4));
  const dominantLabel = Object.hasOwn(POLLUTANT_LABELS, dominantKey)
    ? Reflect.get(POLLUTANT_LABELS, dominantKey)
    : 'PM2.5';
  return {
    ...classifyNaqi(Math.max(0, maxIndex)),
    dominantPollutant: dominantLabel,
    subIndices,
    coMgM3: roundedCo
  };
}

/**
 * Invert CPCB PM2.5 NAQI sub-index into PM2.5 concentration (ug/m3).
 * Extrapolates cleanly above sub-index 500 without capping at 999 ug/m3 (sub-index 999 -> 1028.7 ug/m3).
 * @param {number} subIndex
 * @returns {number}
 */
export function cpcbPm25SubIndexToUgM3(subIndex) {
  if (!Number.isFinite(subIndex) || subIndex <= 0) {
    return 0;
  }
  return Number(interpolatePiecewise(subIndex, CPCB_PM25_INVERSE_BREAKPOINTS, Infinity).toFixed(1));
}

/**
 * Invert US EPA PM2.5 AQI (used by WAQI iaqi.pm25.v) into raw PM2.5 concentration (ug/m3).
 * @param {number} aqi
 * @returns {number}
 */
export function usEpaPm25AqiToUgM3(aqi) {
  if (!Number.isFinite(aqi) || aqi <= 0) {
    return 0;
  }
  return Number(interpolatePiecewise(Math.min(999, aqi), US_EPA_PM25_BREAKPOINTS, Infinity).toFixed(1));
}

/**
 * Compute Planetary Boundary Layer Ventilation Coefficient (VC = pblMeters * windSpeed10mMs)
 * and classify thermal inversion trapping risk.
 * @param {number | null | undefined} pblMeters
 * @param {number | null | undefined} windSpeed10mMs
 * @returns {InversionRiskResult}
 */
export function computeInversionRisk(pblMeters, windSpeed10mMs) {
  const pbl = toNonNegFinite(pblMeters);
  const wind = toNonNegFinite(windSpeed10mMs);
  if (pbl === null || wind === null) {
    return {
      ventilationCoefficient: null,
      inversionRisk: 'Moderate',
      pblMeters: pbl,
      windSpeed10mMs: wind
    };
  }
  const ventilationCoefficient = Math.round(pbl * wind);
  /** @type {InversionRiskLevel} */
  let inversionRisk = 'Low';
  if (pbl < 400 || (pbl < 700 && wind < 1.5)) {
    inversionRisk = 'High';
  } else if (pbl < 1200) {
    inversionRisk = 'Moderate';
  }
  return {
    ventilationCoefficient,
    inversionRisk,
    pblMeters: Math.round(pbl),
    windSpeed10mMs: Number(wind.toFixed(2))
  };
}

/**
 * Normalize an hourly forecast item so raw Open-Meteo aliases work seamlessly.
 * @param {Record<string, unknown>} item
 * @returns {Record<string, unknown>}
 */
function normalizeHourlyItem(item) {
  const pm25 = firstValidNumber(item.pm25, item.pm2_5) ?? 0;
  const pblMeters = firstValidNumber(item.pblMeters, item.boundary_layer_height) ?? 600;
  const windSpeed10mMs = firstValidNumber(item.windSpeed10mMs, item.wind_speed_10m) ?? 1.5;
  const rh = firstValidNumber(item.rh, item.relative_humidity_2m);
  return { ...item, pm25, pblMeters, windSpeed10mMs, ...(rh !== null ? { rh } : {}) };
}

/**
 * Compute PBL trapping weight w(t) = clamp((1200 - pbl) / 800, 0.2, 1.0).
 * @param {number | undefined} pblMeters
 * @returns {number}
 */
function pblTrappingWeight(pblMeters) {
  const safePbl = typeof pblMeters === 'number' && Number.isFinite(pblMeters) ? pblMeters : 600;
  return clamp((1200 - safePbl) / 800, 0.2, 1.0);
}

/**
 * Apply Physics-Weighted Diurnal PBL Calibration against a ground PM2.5 reading.
 * Anchors k0 = clamp(observedPm25 / max(modelNow, 1), 0.5, 4.0) and modulates each hour
 * by its PBL trapping weight w(t) relative to w(t0) so midday dispersion stays realistic.
 * @param {readonly Record<string, unknown>[]} hourly24h
 * @param {number | null | undefined} observedPm25
 * @param {number} [anchorIndex]
 * @returns {Record<string, unknown>[]}
 */
export function applyPblCalibration(hourly24h, observedPm25, anchorIndex = 0) {
  if (!Array.isArray(hourly24h) || hourly24h.length === 0) {
    return [];
  }
  const normalized = hourly24h.map(normalizeHourlyItem);
  const obs = toNonNegFinite(observedPm25);
  if (obs === null) {
    return normalized;
  }

  const idx = clamp(Math.trunc(anchorIndex), 0, normalized.length - 1);
  const anchor = normalized[idx];
  const rawAnchor = Math.max(0, Number(anchor.pm25) || 0);
  const modelNow = Math.max(rawAnchor, 1);
  const k0 = clamp(obs / modelNow, 0.5, 4.0);
  const w0 = pblTrappingWeight(Number(anchor.pblMeters));
  const useAdditiveZeroAnchor = rawAnchor === 0 && obs > 0;

  return normalized.map((item) => {
    const rawPm25 = Math.max(0, Number(item.pm25) || 0);
    const weightRatio = pblTrappingWeight(Number(item.pblMeters)) / w0;
    const factor = clamp(1 + (k0 - 1) * weightRatio, 0.5, 4.0);
    const calibratedPm25 = useAdditiveZeroAnchor
      ? Math.round(rawPm25 + obs * clamp(weightRatio, 0.2, 4.0))
      : Math.round(rawPm25 * factor);
    return {
      ...item,
      rawPm25,
      pm25: calibratedPm25,
      calibrationFactor: Number(factor.toFixed(2))
    };
  });
}

/**
 * Extract integer IST hour (0..23) from a forecast entry.
 * @param {Record<string, unknown>} entry
 * @param {number} fallbackIdx
 * @returns {number}
 */
function extractIstHour(entry, fallbackIdx) {
  const numericHour = entry.istHour ?? entry.hour;
  if (typeof numericHour === 'number' && Number.isFinite(numericHour)) {
    return normalizeHour24(numericHour);
  }
  if (typeof entry.time !== 'string') {
    return normalizeHour24(fallbackIdx);
  }
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(entry.time)) {
    const utcMs = Date.parse(entry.time);
    if (Number.isFinite(utcMs)) {
      return new Date(utcMs + IST_OFFSET_MS).getUTCHours();
    }
  }
  const match = entry.time.match(/(?:T|^)(\d{2}):(\d{2})/);
  if (!match) {
    return normalizeHour24(fallbackIdx);
  }
  return normalizeHour24(Number(match[1]));
}

/**
 * Format integer hour (0..23) as HH:00.
 * @param {number} hour
 * @returns {string}
 */
function formatHourLabel(hour) {
  return `${String(normalizeHour24(hour)).padStart(2, '0')}:00`;
}

/**
 * Build scored contiguous 2h pairs from an hourly slice.
 * @param {readonly { pm25: number, vc: number, hour: number }[]} points
 * @param {boolean} daytimeOnly
 * @returns {{ startHour: number, endHour: number, avgPm25: number, maxPm25: number, avgVc: number }[]}
 */
function collectTwoHourPairs(points, daytimeOnly) {
  const pairs = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (b.hour !== (a.hour + 1) % 24) {
      continue;
    }
    const inDaytime = a.hour >= 9 && a.hour <= 16 && b.hour >= 10 && b.hour <= 17;
    if (daytimeOnly && !inDaytime) {
      continue;
    }
    pairs.push({
      startHour: a.hour,
      endHour: (b.hour + 1) % 24,
      avgPm25: Math.round((a.pm25 + b.pm25) / 2),
      maxPm25: Math.round(Math.max(a.pm25, b.pm25)),
      avgVc: Math.round((a.vc + b.vc) / 2)
    });
  }
  return pairs;
}

/**
 * Classify daytime ventilation confidence from PM2.5 average concentration.
 * @param {number} avgPm25
 * @returns {'safe' | 'brief_only' | 'avoid'}
 */
function ventilationConfidence(avgPm25) {
  if (avgPm25 <= DAYTIME_VENTILATION_PM25_LIMITS.SAFE_MAX) {
    return 'safe';
  }
  if (avgPm25 <= DAYTIME_VENTILATION_PM25_LIMITS.BRIEF_MAX) {
    return 'brief_only';
  }
  return 'avoid';
}

/**
 * Select optimal ventilation pair (lowest PM2.5, tie-break highest VC).
 * @param {readonly { startHour: number, endHour: number, avgPm25: number, maxPm25: number, avgVc: number }[]} list
 * @param {{ startHour: number, endHour: number, avgPm25: number, maxPm25: number, avgVc: number }} fallback
 * @returns {{ startHour: number, endHour: number, avgPm25: number, maxPm25: number, avgVc: number }}
 */
function pickLowestPmPair(list, fallback) {
  return list.reduce((acc, cur) => {
    if (cur.avgPm25 !== acc.avgPm25) {
      return cur.avgPm25 < acc.avgPm25 ? cur : acc;
    }
    return cur.avgVc > acc.avgVc ? cur : acc;
  }, list[0] ?? fallback);
}

/**
 * Project a raw hourly forecast entry into a normalized ventilation scoring point.
 * @param {Record<string, unknown>} entry
 * @param {number} idx
 * @returns {{ hour: number, pm25: number, vc: number }}
 */
function toHourlyVentPoint(entry, idx) {
  const item = normalizeHourlyItem(entry);
  return {
    hour: extractIstHour(item, idx),
    pm25: Math.max(0, Number(item.pm25)),
    vc: Number(item.ventilationCoefficient) || Number(item.pblMeters) * Number(item.windSpeed10mMs)
  };
}

/**
 * Detect the optimal daytime (09:00-18:00 IST) 2h ventilation window and peak smog window.
 * @param {readonly Record<string, unknown>[]} hourly24h
 * @returns {VentilationWindow & { peakSmogWindow: PeakSmogWindow }}
 */
export function findVentilationWindow(hourly24h) {
  if (!Array.isArray(hourly24h) || hourly24h.length === 0) {
    return {
      startHour: 13,
      endHour: 15,
      label: '13:00–15:00 IST',
      avgPm25: 0,
      confidence: 'safe',
      isDaytime: true,
      peakSmogWindow: { startHour: 21, endHour: 23, label: '21:00–23:00 IST', avgPm25: 0, maxPm25: 0 }
    };
  }

  const points = hourly24h.map(toHourlyVentPoint);

  const daytimePairs = collectTwoHourPairs(points, true);
  const allPairs = collectTwoHourPairs(points, false);
  const fallback = {
    startHour: points[0].hour,
    endHour: (points[0].hour + 2) % 24,
    avgPm25: points[0].pm25,
    maxPm25: points[0].pm25,
    avgVc: points[0].vc
  };
  const best = pickLowestPmPair(daytimePairs.length > 0 ? daytimePairs : allPairs, fallback);
  const peakSource = allPairs.length > 0 ? allPairs : [fallback];
  const peak = peakSource.reduce((acc, cur) => (cur.avgPm25 > acc.avgPm25 ? cur : acc), peakSource[0]);

  return {
    startHour: best.startHour,
    endHour: best.endHour,
    label: `${formatHourLabel(best.startHour)}–${formatHourLabel(best.endHour)} IST`,
    avgPm25: best.avgPm25,
    confidence: ventilationConfidence(best.avgPm25),
    isDaytime: daytimePairs.length > 0,
    peakSmogWindow: {
      startHour: peak.startHour,
      endHour: peak.endHour,
      label: `${formatHourLabel(peak.startHour)}–${formatHourLabel(peak.endHour)} IST`,
      avgPm25: peak.avgPm25,
      maxPm25: peak.maxPm25
    }
  };
}

/**
 * Generate a deterministic 24h hourly curve from realistic diurnal weights.
 * @param {Record<string, number>} cfg
 * @returns {Record<string, unknown>[]}
 */
function buildDiurnalCurve(cfg) {
  const hours = [];
  for (let h = 0; h < 24; h += 1) {
    const mixing = clamp(Math.sin(((h - 7) / 14) * Math.PI), 0, 1);
    const inversionWeight = 1 - mixing;
    const rushFactor = RUSH_HOURS.has(h) ? 1.15 : 1.0;
    const pm25 = Math.round((cfg.basePm25 + cfg.amplitudePm25 * inversionWeight) * rushFactor);
    const pblMeters = Math.round(cfg.pblNight + (cfg.pblDay - cfg.pblNight) * mixing);
    const windSpeed10mMs = Number((cfg.windNight + (cfg.windDay - cfg.windNight) * mixing).toFixed(2));
    const rh = Math.round(cfg.rhNight - (cfg.rhNight - cfg.rhDay) * mixing);
    const no2 = Math.round(cfg.no2Base * (0.65 + 0.55 * inversionWeight) * rushFactor);
    const o3 = Math.round(18 + cfg.o3Peak * mixing);
    const coUgM3 = Math.round(cfg.coUgBase * (0.7 + 0.6 * inversionWeight) * rushFactor);
    const pm10 = Math.round(pm25 * cfg.pm10Ratio);
    const so2 = Math.round(cfg.so2Base * (0.8 + 0.3 * inversionWeight));
    const risk = computeInversionRisk(pblMeters, windSpeed10mMs);
    const naqiMeta = computeNaqi({ pm25, pm10, no2, so2, o3, coUgM3 });

    hours.push({
      time: `2026-11-25T${String(h).padStart(2, '0')}:00`,
      istHour: h,
      pm25,
      pm10,
      no2,
      so2,
      o3,
      coUgM3,
      coMgM3: naqiMeta.coMgM3,
      rh,
      pblMeters: risk.pblMeters,
      windSpeed10mMs: risk.windSpeed10mMs,
      ventilationCoefficient: risk.ventilationCoefficient,
      inversionRisk: risk.inversionRisk,
      naqi: naqiMeta.naqi,
      category: naqiMeta.category,
      grapStage: naqiMeta.grapStage
    });
  }
  return hours;
}

/**
 * Curated Winter Smog Crisis Presets with realistic 24h PBL, wind, and pollutant profiles.
 */
export const SCENARIO_PRESETS = Object.freeze({
  'delhi-severe': Object.freeze({
    id: 'delhi-severe',
    label: 'Delhi Winter Inversion (Severe)',
    labelHi: 'दिल्ली शीतकालीन धुंध (गंभीर)',
    city: 'Delhi (Anand Vihar)',
    lat: 28.6469,
    lon: 77.316,
    hourly24h: Object.freeze(
      buildDiurnalCurve({
        basePm25: 138,
        amplitudePm25: 145,
        pm10Ratio: 1.58,
        no2Base: 68,
        so2Base: 22,
        o3Peak: 58,
        coUgBase: 1650,
        pblNight: 185,
        pblDay: 1020,
        windNight: 0.85,
        windDay: 2.35,
        rhNight: 84,
        rhDay: 48
      })
    )
  }),
  'igp-very-poor': Object.freeze({
    id: 'igp-very-poor',
    label: 'IGP Plain Haze (Very Poor)',
    labelHi: 'गंगा का मैदानी कोहरा (बहुत खराब)',
    city: 'Patna (IGP Plain)',
    lat: 25.5941,
    lon: 85.1376,
    hourly24h: Object.freeze(
      buildDiurnalCurve({
        basePm25: 82,
        amplitudePm25: 108,
        pm10Ratio: 1.52,
        no2Base: 48,
        so2Base: 18,
        o3Peak: 54,
        coUgBase: 1180,
        pblNight: 240,
        pblDay: 1180,
        windNight: 1.1,
        windDay: 2.75,
        rhNight: 82,
        rhDay: 46
      })
    )
  }),
  'coastal-moderate': Object.freeze({
    id: 'coastal-moderate',
    label: 'Coastal Sea-Breeze (Satisfactory)',
    labelHi: 'तटीय समुद्री हवा (संतोषजनक)',
    city: 'Mumbai (Worli)',
    lat: 19.0176,
    lon: 72.8162,
    hourly24h: Object.freeze(
      buildDiurnalCurve({
        basePm25: 32,
        amplitudePm25: 26,
        pm10Ratio: 1.72,
        no2Base: 34,
        so2Base: 14,
        o3Peak: 46,
        coUgBase: 760,
        pblNight: 560,
        pblDay: 1480,
        windNight: 2.4,
        windDay: 4.5,
        rhNight: 74,
        rhDay: 58
      })
    )
  })
});

/**
 * Resolve diurnal PM2.5 trend classification from delta relative to yesterday.
 * @param {number} deltaPm25
 * @returns {'worse' | 'better' | 'steady'}
 */
function resolveTrend(deltaPm25) {
  if (deltaPm25 > 12) {
    return 'worse';
  }
  if (deltaPm25 < -12) {
    return 'better';
  }
  return 'steady';
}

/**
 * Build yesterday-comparison delta summary for "What Changed Today".
 * @param {Record<string, unknown>} current
 * @param {{ peakPm25: number, naqi?: number }} yesterday
 * @param {number} peakPm25
 * @param {number} peakToMiddayRatio
 * @returns {{
 *   deltaPm25: number,
 *   deltaNaqi: number,
 *   peakToMiddayRatio: number,
 *   trend: 'worse' | 'better' | 'steady',
 *   summaryEn: string,
 *   summaryHi: string
 * }}
 */
function buildYesterdayDelta(current, yesterday, peakPm25, peakToMiddayRatio) {
  const deltaPm25 = Math.round(peakPm25 - yesterday.peakPm25);
  const deltaNaqi = typeof yesterday.naqi === 'number' && Number.isFinite(yesterday.naqi)
    ? Math.round(Number(current.naqi) - yesterday.naqi)
    : 0;
  const trend = resolveTrend(deltaPm25);
  const sign = deltaPm25 >= 0 ? '+' : '';
  return {
    deltaPm25,
    deltaNaqi,
    peakToMiddayRatio,
    trend,
    summaryEn: `Peak PM2.5 is ${sign}${deltaPm25} µg/m³ vs yesterday (${peakToMiddayRatio}× diurnal swing).`,
    summaryHi: `कल की तुलना में अधिकतम PM2.5 ${sign}${deltaPm25} µg/m³ है (दिन-रात का अंतर ${peakToMiddayRatio}×)।`
  };
}

/**
 * Summarize "What Changed Today" comparing current inversion vs afternoon mixing or yesterday.
 * @param {readonly Record<string, unknown>[]} hourly24h
 * @param {Record<string, unknown>} current
 * @param {{ peakPm25?: number, naqi?: number } | null | undefined} yesterday
 * @returns {{
 *   deltaPm25: number | null,
 *   deltaNaqi: number | null,
 *   peakToMiddayRatio: number,
 *   trend: 'worse' | 'better' | 'steady',
 *   summaryEn: string,
 *   summaryHi: string
 * }}
 */
function buildWhatChangedDelta(hourly24h, current, yesterday) {
  const pmValues = hourly24h.map((h) => Number(h.pm25) || 0);
  const peakPm25 = Math.max(...pmValues, Number(current.pm25));
  const minPm25 = Math.min(...pmValues, Number(current.pm25));
  const peakToMiddayRatio = Number((peakPm25 / Math.max(minPm25, 1)).toFixed(1));

  if (yesterday && typeof yesterday.peakPm25 === 'number' && Number.isFinite(yesterday.peakPm25)) {
    return buildYesterdayDelta(current, { peakPm25: yesterday.peakPm25, naqi: yesterday.naqi }, peakPm25, peakToMiddayRatio);
  }

  const highTrap = current.inversionRisk === 'High';
  /** @type {'worse' | 'better' | 'steady'} */
  let trend = 'steady';
  if (highTrap) {
    trend = 'worse';
  } else if (current.inversionRisk === 'Low') {
    trend = 'better';
  }
  return {
    deltaPm25: null,
    deltaNaqi: null,
    peakToMiddayRatio,
    trend,
    summaryEn: highTrap
      ? `Shallow PBL (${current.pblMeters} m, VC ${current.ventilationCoefficient} m²/s) drives a ${peakToMiddayRatio}× smog swing between inversion hours and midday lift.`
      : `Boundary layer lifts to allow ${peakToMiddayRatio}× cleaner dispersion during midday mixing hours.`,
    summaryHi: highTrap
      ? `कमज़ोर हवा व निचली परत (${current.pblMeters} m, VC ${current.ventilationCoefficient} m²/s) से रात और दोपहर के प्रदूषण में ${peakToMiddayRatio}× अंतर है।`
      : `दिन की ऊँची परत व हवा से दोपहर में प्रदूषण ${peakToMiddayRatio}× तक कम होता है।`
  };
}

/**
 * Resolve observed PM2.5 value from explicit PM2.5, calibrated AQI, or WAQI US EPA AQI.
 * @param {Record<string, unknown>} input
 * @returns {{ observedPm25: number | null, source: string | null }}
 */
function resolveCalibrationInput(input) {
  const directPm25 = firstValidNumber(input.observedPm25, input.calibratedPm25);
  if (directPm25 !== null) {
    const src = typeof input.calibrationSource === 'string' ? input.calibrationSource : 'local-pm25';
    return { observedPm25: directPm25, source: src };
  }
  const waqi = toNonNegFinite(input.waqiUsEpaPm25Aqi);
  if (waqi !== null && waqi > 0) {
    return { observedPm25: usEpaPm25AqiToUgM3(waqi), source: 'waqi-us-epa' };
  }
  const calAqi = toNonNegFinite(input.calibratedAqi);
  if (calAqi !== null && calAqi > 0) {
    return { observedPm25: cpcbPm25SubIndexToUgM3(calAqi), source: 'local-naqi' };
  }
  return { observedPm25: null, source: null };
}

/**
 * Enrich an hourly item with full NAQI sub-indices and inversion metrics.
 * @param {Record<string, unknown>} item
 * @param {number} idx
 * @returns {Record<string, unknown>}
 */
function enrichHourlyPoint(item, idx) {
  const risk = computeInversionRisk(Number(item.pblMeters), Number(item.windSpeed10mMs));
  const naqiMeta = computeNaqi(item);
  return {
    ...item,
    istHour: extractIstHour(item, idx),
    coMgM3: naqiMeta.coMgM3,
    naqi: naqiMeta.naqi,
    dominantPollutant: naqiMeta.dominantPollutant,
    subIndices: naqiMeta.subIndices,
    category: naqiMeta.category,
    categoryHi: naqiMeta.categoryHi,
    band: naqiMeta.band,
    grapStage: naqiMeta.grapStage,
    ventilationCoefficient: risk.ventilationCoefficient,
    inversionRisk: risk.inversionRisk
  };
}

/**
 * Resolve location metadata from snapshot input and fallback preset.
 * @param {Record<string, unknown>} safeInput
 * @param {typeof SCENARIO_PRESETS['delhi-severe']} preset
 * @param {boolean} hasCustomHourly
 * @returns {Record<string, unknown>}
 */
function resolveLocationMeta(safeInput, preset, hasCustomHourly) {
  return {
    city: safeInput.city ?? preset.city,
    lat: safeInput.lat ?? preset.lat,
    lon: safeInput.lon ?? preset.lon,
    presetId: hasCustomHourly ? (safeInput.presetId ?? null) : preset.id,
    source: safeInput.source ?? 'preset'
  };
}

/**
 * Resolve anchor index for current snapshot hour (0 for custom live series unless currentHourIst given).
 * Presets default to the current real IST hour when currentHourIst is omitted.
 * @param {readonly Record<string, unknown>[]} baseHourly
 * @param {unknown} currentHourIst
 * @param {boolean} hasCustomHourly
 * @returns {number}
 */
function resolveAnchorIndex(baseHourly, currentHourIst, hasCustomHourly) {
  if (hasCustomHourly && !Number.isFinite(currentHourIst)) {
    return 0;
  }
  const targetHour = Number.isFinite(currentHourIst)
    ? normalizeHour24(Number(currentHourIst))
    : new Date(Date.now() + IST_OFFSET_MS).getUTCHours();
  return Math.max(0, baseHourly.findIndex((h, idx) => extractIstHour(h, idx) === targetHour));
}

/**
 * Return non-empty hourly record array or null.
 * @param {unknown} raw
 * @returns {readonly Record<string, unknown>[] | null}
 */
function asNonEmptyHourly(raw) {
  return Array.isArray(raw) && raw.length > 0 ? /** @type {readonly Record<string, unknown>[]} */ (raw) : null;
}

/**
 * Resolve today's 24h slice and optional tomorrow 24h slice from snapshot input or preset.
 * @param {Record<string, unknown>} safeInput
 * @param {typeof SCENARIO_PRESETS['delhi-severe']} preset
 * @returns {{
 *   hasCustomHourly: boolean,
 *   baseHourly: readonly Record<string, unknown>[],
 *   tomorrowInput: readonly Record<string, unknown>[] | null
 * }}
 */
function resolveHourlySlices(safeInput, preset) {
  const list24 = asNonEmptyHourly(safeInput.hourly24h);
  const list48 = asNonEmptyHourly(safeInput.hourly48h);
  const primary = list24 ?? list48;
  if (!primary) {
    return { hasCustomHourly: false, baseHourly: preset.hourly24h, tomorrowInput: null };
  }
  const tomorrowSrc = list48 && list48.length > 24 ? list48 : primary;
  const tomorrowInput = tomorrowSrc.length > 24 ? tomorrowSrc.slice(24, 48) : null;
  return { hasCustomHourly: true, baseHourly: primary.slice(0, 24), tomorrowInput };
}

/**
 * Resolve curated preset spec safely from presetId without prototype collisions.
 * @param {unknown} presetId
 * @returns {typeof SCENARIO_PRESETS['delhi-severe']}
 */
function resolvePreset(presetId) {
  const key = typeof presetId === 'string' && Object.hasOwn(SCENARIO_PRESETS, presetId) ? presetId : 'delhi-severe';
  return Reflect.get(SCENARIO_PRESETS, key);
}

/**
 * Build a complete normalized Air Quality snapshot from a preset or live hourly series.
 * @param {Record<string, unknown> | null} [input]
 * @returns {Record<string, any>}
 */
export function buildAirQualitySnapshot(input = {}) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const preset = resolvePreset(safeInput.presetId);
  const { hasCustomHourly, baseHourly, tomorrowInput } = resolveHourlySlices(safeInput, preset);
  const anchorIdx = resolveAnchorIndex(baseHourly, safeInput.currentHourIst, hasCustomHourly);
  const cal = resolveCalibrationInput(safeInput);
  const combined = tomorrowInput ? [...baseHourly, ...tomorrowInput] : baseHourly;
  const calibrated = applyPblCalibration(combined, cal.observedPm25, anchorIdx);
  const hourly24h = calibrated.slice(0, baseHourly.length).map(enrichHourlyPoint);
  const tomorrowSlice = tomorrowInput ? calibrated.slice(baseHourly.length) : null;

  const current = hourly24h[anchorIdx] ?? hourly24h[0];
  const { peakSmogWindow, ...ventilationWindow } = findVentilationWindow(hourly24h);
  const tomorrowWindow = tomorrowSlice ? findVentilationWindow(tomorrowSlice) : null;
  const yesterday = /** @type {{ peakPm25?: number, naqi?: number } | null} */ (
    safeInput.yesterday && typeof safeInput.yesterday === 'object' ? safeInput.yesterday : null
  );

  return {
    location: resolveLocationMeta(safeInput, preset, hasCustomHourly),
    current,
    calibration: {
      applied: cal.observedPm25 !== null,
      source: cal.source,
      observedPm25: cal.observedPm25,
      k0: current.calibrationFactor ?? 1
    },
    ventilationWindow,
    peakSmogWindow,
    tomorrowWindow,
    whatChangedToday: buildWhatChangedDelta(hourly24h, current, yesterday),
    hourly24h
  };
}
