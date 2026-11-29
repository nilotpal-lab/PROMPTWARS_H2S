/**
 * @fileoverview Accessible non-interactive SVG chart & segmented dose bar builders
 * plus synchronized 24h HTML table population (100% XSS-safe, zero inline styles).
 */

import { GRAP_LABELS, clamp, normalizeHour24 } from '../lib/aqi.js';
import { formatNumber } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PLOT = Object.freeze({ left: 52, right: 540, top: 72, bottom: 252, width: 488, height: 180 });

/**
 * Create an SVG namespaced element with attributes and optional textContent.
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {string | number | null} [text]
 * @returns {SVGElement}
 */
export function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== null) {
    node.textContent = String(text);
  }
  return node;
}

/**
 * Build a diagonal hatch SVG pattern for color-blind accessible chart fills.
 * @param {string} id
 * @param {string} bgHex
 * @param {string} stripeHex
 * @param {number} angle
 * @returns {SVGElement}
 */
function createHatchPattern(id, bgHex, stripeHex, angle) {
  const pattern = svgEl('pattern', {
    id,
    width: 8,
    height: 8,
    patternUnits: 'userSpaceOnUse',
    patternTransform: `rotate(${angle})`
  });
  pattern.append(svgEl('rect', { width: 8, height: 8, fill: bgHex }));
  pattern.append(svgEl('line', { x1: 0, y1: 0, x2: 0, y2: 8, stroke: stripeHex, 'stroke-width': 2.2, 'stroke-opacity': 0.35 }));
  return pattern;
}

/**
 * Build `<defs>` hatch patterns for the 24-hour PM2.5 chart.
 * @returns {SVGElement}
 */
function buildChartDefs() {
  const defs = svgEl('defs');
  defs.append(createHatchPattern('vent-hatch', '#ECF7F0', '#1E7E45', 45));
  defs.append(createHatchPattern('peak-hatch', '#FDECEC', '#B91C1C', -45));
  return defs;
}

/**
 * Resolve the normalized 0..23 IST hour for an hourly forecast entry.
 * @param {{ istHour?: number } | null | undefined} entry
 * @param {number} idx
 * @returns {number}
 */
function resolveHourAt(entry, idx) {
  const raw = Number(entry?.istHour);
  return Number.isFinite(raw) ? normalizeHour24(raw) : normalizeHour24(idx);
}

/**
 * Collect contiguous index ranges `[startIdx, endIdx]` matching a modular `[startHour, endHour)` window.
 * @param {readonly { istHour?: number }[]} hourly
 * @param {number} startHour
 * @param {number} endHour
 * @returns {Array<[number, number]>}
 */
function collectWindowRuns(hourly, startHour, endHour) {
  const span = normalizeHour24(endHour - startHour) || 2;
  /** @type {Array<[number, number]>} */
  const runs = [];
  let activeStart = -1;

  for (let i = 0; i < hourly.length; i += 1) {
    const hr = resolveHourAt(hourly[i], i);
    const inside = normalizeHour24(hr - startHour) < span;
    if (inside && activeStart < 0) {
      activeStart = i;
    } else if (!inside && activeStart >= 0) {
      runs.push([activeStart, i - 1]);
      activeStart = -1;
    }
  }
  if (activeStart >= 0) {
    runs.push([activeStart, hourly.length - 1]);
  }
  return runs;
}

/**
 * Draw a hatched highlight band rectangle within plot bounds and return its centered label X.
 * @param {SVGElement} svg
 * @param {[number, number]} run
 * @param {number} totalHours
 * @param {string} colorHex
 * @param {string} patternId
 * @returns {number}
 */
function drawBandRect(svg, run, totalHours, colorHex, patternId) {
  const denom = Math.max(totalHours - 1, 1);
  const [startIdx, endIdx] = run;
  const xStart = PLOT.left + (startIdx / denom) * PLOT.width;
  const rawEndX = endIdx + 1 < totalHours
    ? PLOT.left + ((endIdx + 1) / denom) * PLOT.width
    : PLOT.right;
  const rectW = Math.min(PLOT.right - xStart, Math.max(20, rawEndX - xStart));
  const clampedX = clamp(xStart, PLOT.left, PLOT.right - rectW);

  svg.append(svgEl('rect', {
    x: clampedX.toFixed(1),
    y: PLOT.top,
    width: rectW.toFixed(1),
    height: PLOT.height,
    fill: `url(#${patternId})`,
    stroke: colorHex,
    'stroke-width': 1
  }));
  return clamp(clampedX + rectW / 2, PLOT.left + 64, PLOT.right - 64);
}

/**
 * Draw all wrapped runs for a ventilation or peak smog window and return header label placement.
 * @param {SVGElement} svg
 * @param {{ startHour?: number, endHour?: number, label?: string } | null | undefined} win
 * @param {readonly { istHour?: number }[]} hourly
 * @param {string} colorHex
 * @param {string} patternId
 * @returns {{ x: number, text: string, color: string } | null}
 */
function drawWindowBand(svg, win, hourly, colorHex, patternId) {
  if (!win) {
    return null;
  }
  const start = Number.isFinite(Number(win.startHour)) ? normalizeHour24(Number(win.startHour)) : 13;
  const end = Number.isFinite(Number(win.endHour)) ? normalizeHour24(Number(win.endHour)) : normalizeHour24(start + 2);
  const runs = collectWindowRuns(hourly, start, end);
  let labelX = null;

  for (const [idx, run] of runs.entries()) {
    const center = drawBandRect(svg, run, hourly.length, colorHex, patternId);
    if (idx === 0) {
      labelX = center;
    }
  }
  return labelX !== null && win.label ? { x: labelX, text: String(win.label), color: colorHex } : null;
}

/**
 * Render non-overlapping ventilation and peak smog callout labels above the plot area.
 * @param {SVGElement} svg
 * @param {{ x: number, text: string, color: string } | null} ventLabel
 * @param {{ x: number, text: string, color: string } | null} peakLabel
 */
function drawHeaderBandLabels(svg, ventLabel, peakLabel) {
  /** @type {Array<{ x: number, text: string, color: string }>} */
  const placed = [ventLabel, peakLabel].filter(
    /** @param {{ x: number, text: string, color: string } | null} entry @returns {entry is { x: number, text: string, color: string }} */
    (entry) => Boolean(entry)
  );
  const tooClose = placed.length === 2 && Math.abs(placed[0].x - placed[1].x) < 168;
  if (tooClose) {
    if (placed[0].x <= placed[1].x) {
      placed[0].x = Math.max(PLOT.left + 68, placed[0].x - 36);
      placed[1].x = Math.min(PLOT.right - 68, placed[1].x + 36);
    } else {
      placed[1].x = Math.max(PLOT.left + 68, placed[1].x - 36);
      placed[0].x = Math.min(PLOT.right - 68, placed[0].x + 36);
    }
  }
  for (const [idx, item] of placed.entries()) {
    const yPos = idx === 1 && tooClose ? 62 : 42;
    svg.append(svgEl('text', {
      x: item.x.toFixed(1),
      y: yPos,
      'text-anchor': 'middle',
      fill: item.color,
      'font-size': 13.5,
      'font-weight': 600
    }, item.text));
  }
}

/**
 * Select 3-hour tick indices along the 24-hour X-axis.
 * @param {readonly { istHour?: number }[]} hourly
 * @returns {number[]}
 */
function collectAxisTickIndices(hourly) {
  const indices = [];
  for (let i = 0; i < hourly.length; i += 1) {
    if (resolveHourAt(hourly[i], i) % 3 === 0) {
      indices.push(i);
    }
  }
  if (indices.length >= 2) {
    return indices;
  }
  return hourly.length > 1 ? [0, hourly.length - 1] : [0];
}

/**
 * Draw horizontal grid lines, the 90 µg/m³ threshold line, and X-axis time ticks.
 * @param {SVGElement} svg
 * @param {number} maxY
 * @param {readonly { istHour?: number }[]} hourly
 */
function drawGridAndAxes(svg, maxY, hourly) {
  for (const val of [0, Math.round(maxY / 2), maxY]) {
    const y = PLOT.bottom - (val / maxY) * PLOT.height;
    svg.append(svgEl('line', { x1: PLOT.left, y1: y.toFixed(1), x2: PLOT.right, y2: y.toFixed(1), stroke: '#CBD2D9', 'stroke-width': 1 }));
    svg.append(svgEl('text', { x: PLOT.left - 8, y: (y + 5).toFixed(1), 'text-anchor': 'end', fill: '#4A5565', 'font-size': 14.5 }, val));
  }

  const thresholdY = PLOT.bottom - (Math.min(90, maxY) / maxY) * PLOT.height;
  svg.append(svgEl('line', {
    x1: PLOT.left,
    y1: thresholdY.toFixed(1),
    x2: PLOT.right,
    y2: thresholdY.toFixed(1),
    stroke: '#9A6700',
    'stroke-width': 1.5,
    'stroke-dasharray': '5 4'
  }));
  const thresholdLabelY = thresholdY - 7 >= PLOT.top + 14 ? thresholdY - 7 : thresholdY + 16;
  svg.append(svgEl('text', { x: PLOT.left + 6, y: thresholdLabelY.toFixed(1), 'text-anchor': 'start', fill: '#593900', 'font-size': 14, 'font-weight': 600 }, '90 µg/m³'));

  const denom = Math.max(hourly.length - 1, 1);
  for (const idx of collectAxisTickIndices(hourly)) {
    const hr = resolveHourAt(hourly[idx], idx);
    const x = clamp(PLOT.left + (idx / denom) * PLOT.width, PLOT.left + 18, PLOT.right - 18);
    svg.append(svgEl('text', { x: x.toFixed(1), y: 277, 'text-anchor': 'middle', fill: '#4A5565', 'font-size': 14.5 }, `${String(hr).padStart(2, '0')}:00`));
  }
}

/**
 * Draw the top legend strip for the 24-hour PM2.5 chart.
 * @param {SVGElement} svg
 * @param {boolean} isHi
 */
function drawLegend(svg, isHi) {
  const items = [
    { x: 52, fill: '#0B57D0', stroke: '#0B57D0', label: 'PM2.5 (µg/m³)' },
    { x: 196, fill: 'url(#vent-hatch)', stroke: '#1E7E45', label: isHi ? 'दोपहर हवा' : 'Daytime flush' },
    { x: 356, fill: 'url(#peak-hatch)', stroke: '#B91C1C', label: isHi ? 'चरम धुंध' : 'Peak smog' }
  ];
  for (const item of items) {
    svg.append(svgEl('rect', { x: item.x, y: 9, width: 14, height: 14, rx: 3, fill: item.fill, stroke: item.stroke, 'stroke-width': 1 }));
    svg.append(svgEl('text', { x: item.x + 20, y: 20, fill: '#364152', 'font-size': 13.5, 'font-weight': 500 }, item.label));
  }
}

/**
 * Draw the PM2.5 area fill, curve polyline, and current-hour point marker.
 * @param {SVGElement} svg
 * @param {readonly number[]} values
 * @param {readonly { istHour?: number }[]} hourly
 * @param {number} maxY
 * @param {number} currentHour
 */
function drawCurveAndMarker(svg, values, hourly, maxY, currentHour) {
  const denom = Math.max(hourly.length - 1, 1);
  const pts = values.map((v, idx) => {
    const x = PLOT.left + (idx / denom) * PLOT.width;
    const y = PLOT.bottom - (v / maxY) * PLOT.height;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });

  const linePts = pts.map(([x, y]) => `${x},${y}`).join(' ');
  const pathSegments = pts.map(([x, y]) => `${x},${y}`).join(' L');
  const areaPath = `M${pts[0][0]},${PLOT.bottom} L${pathSegments} L${pts[pts.length - 1][0]},${PLOT.bottom} Z`;

  svg.append(svgEl('path', { d: areaPath, fill: '#0B57D0', 'fill-opacity': 0.08 }));
  svg.append(svgEl('polyline', { points: linePts, fill: 'none', stroke: '#0B57D0', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));

  const foundIdx = hourly.findIndex((h, i) => resolveHourAt(h, i) === currentHour);
  const activePt = pts[foundIdx >= 0 ? foundIdx : 0];
  svg.append(svgEl('circle', { cx: activePt[0], cy: activePt[1], r: 6, fill: '#0B57D0', stroke: '#FFFFFF', 'stroke-width': 2 }));
}

/**
 * Build accessible SVG `<title>` and `<desc>` nodes summarizing the 24-hour curve.
 * @param {Record<string, any>} snapshot
 * @param {readonly number[]} values
 * @param {boolean} isHi
 * @returns {[SVGElement, SVGElement]}
 */
function buildChartTitleDesc(snapshot, values, isHi) {
  const city = snapshot.location?.city || 'City';
  const ventLabel = snapshot.ventilationWindow?.label || '';
  const peakLabel = snapshot.peakSmogWindow?.label || '';
  const titleText = isHi ? `${city} 24-घंटे PM2.5 वक्र` : `${city} 24-hour PM2.5 curve`;
  const descText = isHi
    ? `न्यूनतम ${Math.min(...values)} और अधिकतम ${Math.max(...values)} µg/m³। दोपहर वेंटिलेशन समय ${ventLabel}।`
    : `PM2.5 ranges from ${Math.min(...values)} to ${Math.max(...values)} µg/m³. Best daytime window ${ventLabel}; peak smog ${peakLabel}.`;
  return [
    svgEl('title', { id: 'pm25-chart-title' }, titleText),
    svgEl('desc', { id: 'pm25-chart-desc' }, descText)
  ];
}

/**
 * Render non-interactive role="img" 24h PM2.5 curve SVG with hatch bands & header callouts.
 * @param {SVGElement} svg
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 */
export function renderPm25Chart(svg, snapshot, lang) {
  const hourly = snapshot && Array.isArray(snapshot.hourly24h) ? snapshot.hourly24h.slice(0, 24) : [];
  if (!svg || hourly.length === 0) {
    return;
  }

  const isHi = lang === 'hi';
  const values = hourly.map((h) => Math.max(0, Number(h.pm25) || 0));
  const maxY = Math.ceil(Math.max(...values, 120) / 50) * 50;
  const [titleNode, descNode] = buildChartTitleDesc(snapshot, values, isHi);

  svg.setAttribute('viewBox', '0 0 560 290');
  svg.replaceChildren(titleNode, descNode, buildChartDefs());
  drawLegend(svg, isHi);
  const ventLabel = drawWindowBand(svg, snapshot.ventilationWindow, hourly, '#0F4726', 'vent-hatch');
  const peakLabel = drawWindowBand(svg, snapshot.peakSmogWindow, hourly, '#701111', 'peak-hatch');
  drawHeaderBandLabels(svg, ventLabel, peakLabel);
  drawGridAndAxes(svg, maxY, hourly);

  const curHour = Number.isFinite(Number(snapshot.current?.istHour)) ? Number(snapshot.current.istHour) : resolveHourAt(hourly[0], 0);
  drawCurveAndMarker(svg, values, hourly, maxY, curHour);
}

/**
 * Format localized NAQI category + CAQM GRAP stage label for table rows.
 * @param {{ category?: string, categoryHi?: string, grapStage?: string | null }} item
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function formatCategoryGrap(item, lang) {
  const safeLang = lang === 'hi' ? 'hi' : 'en';
  const baseCat = (safeLang === 'hi' ? item.categoryHi || item.category : item.category) || '—';
  if (!item.grapStage) {
    return baseCat;
  }
  const stageMap = GRAP_LABELS[safeLang];
  const stage = Object.hasOwn(stageMap, item.grapStage) ? Reflect.get(stageMap, item.grapStage) : item.grapStage;
  return `${baseCat} (${stage})`;
}

/**
 * Build a single `<tr>` row for the accessible 24-hour forecast table.
 * @param {Record<string, any>} item
 * @param {number} idx
 * @param {'en' | 'hi'} lang
 * @returns {HTMLTableRowElement}
 */
function buildHourlyRow(item, idx, lang) {
  const tr = document.createElement('tr');
  const hr = resolveHourAt(item, idx);
  const cells = [
    `${String(hr).padStart(2, '0')}:00`,
    formatNumber(Math.round(Number(item.pm25) || 0), lang),
    formatNumber(Math.round(Number(item.naqi) || 0), lang),
    formatNumber(Math.round(Number(item.pblMeters) || 0), lang),
    formatNumber(Math.round(Number(item.ventilationCoefficient) || 0), lang),
    formatCategoryGrap(item, lang)
  ];
  for (const val of cells) {
    const td = document.createElement('td');
    td.textContent = String(val);
    tr.append(td);
  }
  return tr;
}

/**
 * Populate accessible 24-hour forecast table rows with textContent only.
 * @param {HTMLElement} tbody
 * @param {Record<string, unknown>} snapshot
 * @param {'en' | 'hi'} lang
 */
export function renderHourlyDataTable(tbody, snapshot, lang) {
  if (!tbody || !snapshot || !Array.isArray(snapshot.hourly24h)) {
    return;
  }
  const rows = snapshot.hourly24h.map((item, idx) => buildHourlyRow(item, idx, lang));
  tbody.replaceChildren(...rows);
}

/**
 * Build the 3-slice inhaled PM2.5 dose descriptors for SVG rendering.
 * @param {{ commuteOutdoor?: number, cookingIndoor?: number, baselineIndoor?: number }} dose
 * @param {boolean} isHi
 * @returns {Array<{ val: number, fill: string, stroke: string, label: string }>}
 */
function buildDoseSlices(dose, isHi) {
  return [
    { val: Math.max(0, Number(dose.commuteOutdoor) || 0), fill: '#0B57D0', stroke: '#0B57D0', label: isHi ? 'बाहर / सफर से संपर्क' : 'Outdoor / Commute' },
    { val: Math.max(0, Number(dose.cookingIndoor) || 0), fill: 'url(#dose-cook-hatch)', stroke: '#B45309', label: isHi ? 'रसोई / इनडोर धुआं स्रोत' : 'Cooking & Indoor Sources' },
    { val: Math.max(0, Number(dose.baselineIndoor) || 0), fill: 'url(#dose-base-hatch)', stroke: '#4A5565', label: isHi ? 'सामान्य इनडोर हवा' : 'Baseline Indoor Air' }
  ];
}

/**
 * Draw the horizontal dose bar track and proportionally sized slice rectangles.
 * @param {SVGElement} svg
 * @param {readonly { val: number, fill: string, stroke: string }[]} slices
 * @param {number} totalRaw
 */
function drawDoseTrackAndSlices(svg, slices, totalRaw) {
  svg.append(svgEl('rect', { x: 14, y: 14, width: 492, height: 36, rx: 4, fill: '#F1EFEA', stroke: '#CBD2D9', 'stroke-width': 1 }));
  if (totalRaw <= 0) {
    return;
  }
  let cursor = 14;
  for (const s of slices) {
    const segW = (s.val / totalRaw) * 492;
    if (segW >= 1) {
      svg.append(svgEl('rect', { x: cursor.toFixed(1), y: 14, width: segW.toFixed(1), height: 36, fill: s.fill, stroke: s.stroke, 'stroke-width': 1 }));
      cursor += segW;
    }
  }
}

/**
 * Draw stacked legend rows beneath the 3-slice dose bar.
 * @param {SVGElement} svg
 * @param {readonly { val: number, fill: string, stroke: string, label: string }[]} slices
 * @param {number} totalRaw
 * @param {'en' | 'hi'} lang
 */
function drawDoseLegendRows(svg, slices, totalRaw, lang) {
  const unit = lang === 'hi' ? 'µg/दिन' : 'µg/day';
  let legendY = 78;
  for (const s of slices) {
    const pct = totalRaw > 0 ? Math.round((s.val / totalRaw) * 100) : 0;
    svg.append(svgEl('rect', { x: 14, y: legendY - 13, width: 16, height: 16, rx: 3, fill: s.fill, stroke: s.stroke, 'stroke-width': 1 }));
    svg.append(svgEl('text', { x: 38, y: legendY + 1, fill: '#141B24', 'font-size': 14, 'font-weight': 600 }, `${s.label}: ${formatNumber(s.val, lang)} ${unit} (${pct}%)`));
    legendY += 32;
  }
}

/**
 * Render the 3-slice Segmented Lung-Dose SVG Bar with stacked non-overlapping legend rows.
 * @param {SVGElement} svg
 * @param {Record<string, unknown>} impact
 * @param {'en' | 'hi'} lang
 */
export function renderDoseBarSvg(svg, impact, lang) {
  if (!svg || !impact || !impact.dose) {
    return;
  }
  const isHi = lang === 'hi';
  const slices = buildDoseSlices(impact.dose, isHi);
  const totalRaw = slices.reduce((sum, s) => sum + s.val, 0);

  const defs = svgEl('defs');
  defs.append(createHatchPattern('dose-cook-hatch', '#FFF1E6', '#B45309', 45));
  defs.append(createHatchPattern('dose-base-hatch', '#F1EFEA', '#364152', -45));

  const title = svgEl('title', { id: 'dose-bar-title' }, isHi ? '3-भाग फेफड़ों की PM2.5 खुराक' : '3-slice daily inhaled PM2.5 dose breakdown');
  const desc = svgEl('desc', { id: 'dose-bar-desc' }, slices.map((s) => `${s.label}: ${s.val} µg/day`).join('; '));

  svg.setAttribute('viewBox', '0 0 520 168');
  svg.replaceChildren(title, desc, defs);
  drawDoseTrackAndSlices(svg, slices, totalRaw);
  drawDoseLegendRows(svg, slices, totalRaw, lang);
}
