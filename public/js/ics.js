/**
 * @fileoverview RFC 5545 iCalendar generator for daytime ventilation and evening lock-down reminders.
 */

import { IST_OFFSET_MS } from '../lib/aqi.js';
import { getTodayIstKey } from './state.js';

const IST_OFFSET_MINUTES = IST_OFFSET_MS / 60000;

/**
 * Escape RFC 5545 iCalendar property text values.
 * @param {string} text
 * @returns {string}
 */
function escapeIcsText(text) {
  return String(text || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Convert an IST date string and fractional IST hour into a UTC iCalendar timestamp.
 * @param {string} dateStr
 * @param {number} istHourFloat
 * @returns {string}
 */
function istHourToUtcStamp(dateStr, istHourFloat) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const totalMins = Math.round(istHourFloat * 60) - IST_OFFSET_MINUTES;
  const dt = new Date(Date.UTC(y, m - 1, d, 0, totalMins, 0));
  return dt.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
}

/**
 * Resolve ventilation event start and end hours in IST, handling midnight rollover.
 * @param {Record<string, any> | null | undefined} win
 * @returns {{ startHr: number, endHr: number }}
 */
function resolveVentIcsHours(win) {
  const rawStart = Number(win?.startHour);
  const startHr = Number.isFinite(rawStart) ? rawStart : 13;
  const rawEnd = Number(win?.endHour);
  const baseEnd = Number.isFinite(rawEnd) ? rawEnd : startHr + 2;
  const endHr = baseEnd <= startHr ? baseEnd + 24 : baseEnd;
  return { startHr, endHr };
}

/**
 * Build localized iCalendar summary, description, and end hour for the daytime ventilation event.
 * @param {Record<string, any>} win
 * @param {string} city
 * @param {number} startHr
 * @param {number} endHr
 * @param {boolean} isHi
 * @returns {{ endHr: number, summary: string, description: string }}
 */
function buildVentEventMeta(win, city, startHr, endHr, isHi) {
  if (win.confidence === 'avoid') {
    return {
      endHr: startHr + 0.25,
      summary: isHi ? `VayuMitra त्वरित <5 मिनट फ्लश (${city})` : `VayuMitra Brief <5 Min Flush (${city})`,
      description: isHi
        ? `अत्यधिक धुंध (${win.label}, औसत PM2.5 ${win.avgPm25} ug/m3)। लंबी हवा बंद रखें — केवल खाना पकाने के बाद <5 मिनट खिड़की खोलकर प्यूरीफायर हाई पर चलाएं।`
        : `High smog alert (${win.label}, avg PM2.5 ${win.avgPm25} ug/m3). Avoid extended ventilation — flush <5 min only after cooking with purifier on high.`
    };
  }
  return {
    endHr,
    summary: isHi ? `VayuMitra दोपहर वेंटिलेशन (${city})` : `VayuMitra Mid-Day Ventilation (${city})`,
    description: isHi
      ? `दोपहर हवा समय ${win.label}, औसत PM2.5 ${win.avgPm25} ug/m3। घर की CO2 निकालने के लिए 15–20 मिनट खिड़कियां खोलें।`
      : `Midday airing slot ${win.label}, avg PM2.5 ${win.avgPm25} ug/m3. Open opposite windows briefly to purge indoor CO2.`
  };
}

/**
 * Build RFC 5545 .ics calendar reminders for Today's Midday Ventilation & Evening Lockdown.
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
export function buildIcsContent(snapshot, lang) {
  const isHi = lang === 'hi';
  const dateKey = getTodayIstKey();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const win = snapshot?.ventilationWindow || { startHour: 13, endHour: 15, label: '13:00–15:00 IST', avgPm25: 120 };
  const city = String(snapshot?.location?.city || (isHi ? 'भारत' : 'India'));
  const { startHr, endHr } = resolveVentIcsHours(win);
  const vent = buildVentEventMeta(win, city, startHr, endHr, isHi);
  const lockSummary = isHi ? `VayuMitra शाम इन्वर्ज़न लॉक-डाउन (${city})` : `VayuMitra Evening Lock-Down (${city})`;
  const lockDesc = isHi
    ? 'शाम के समय से पहले खिड़कियां बंद करें और खाना बनाते समय रसोई एग्जॉस्ट चलाएं।'
    : 'Close windows before evening chill traps smoke; switch on kitchen exhaust during cooking.';

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//VayuMitra//Air Action Guide//EN',
    'BEGIN:VEVENT',
    `UID:vayumitra-vent-${dateKey}@vayumitra.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${istHourToUtcStamp(dateKey, startHr)}`,
    `DTEND:${istHourToUtcStamp(dateKey, vent.endHr)}`,
    `SUMMARY:${escapeIcsText(vent.summary)}`,
    `DESCRIPTION:${escapeIcsText(vent.description)}`,
    'END:VEVENT',
    'BEGIN:VEVENT',
    `UID:vayumitra-lock-${dateKey}@vayumitra.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${istHourToUtcStamp(dateKey, 17.5)}`,
    `DTEND:${istHourToUtcStamp(dateKey, 18.5)}`,
    `SUMMARY:${escapeIcsText(lockSummary)}`,
    `DESCRIPTION:${escapeIcsText(lockDesc)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\r\n');
}
