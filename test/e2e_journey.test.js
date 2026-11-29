import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { IST_OFFSET_MS } from '../lib/aqi.js';
import { createApp } from '../server/app.js';
import { createAirQualityService } from '../server/airQualityService.js';
import { createSlidingRateLimiter } from '../server/cache.js';
import { createGeminiService } from '../server/geminiService.js';

const PUBLIC_DIR = path.resolve('public');

function buildMockHourlySeries(nowMs) {
  const istTodayStartMs = Date.UTC(
    new Date(nowMs + IST_OFFSET_MS).getUTCFullYear(),
    new Date(nowMs + IST_OFFSET_MS).getUTCMonth(),
    new Date(nowMs + IST_OFFSET_MS).getUTCDate(),
    0,
    0,
    0
  );
  const startMs = istTodayStartMs - 24 * 3600_000;
  const times = [];
  const pm25 = [];
  const pm10 = [];
  const co = [];
  const no2 = [];
  const so2 = [];
  const o3 = [];
  const pbl = [];
  const windKmh = [];
  const rh = [];

  for (let i = 0; i < 72; i += 1) {
    const slotMs = startMs + i * 3600_000;
    const hr = new Date(slotMs).getUTCHours();
    times.push(`${new Date(slotMs).toISOString().slice(0, 13)}:00`);
    const isMidday = hr >= 12 && hr <= 15;
    const basePm = isMidday ? 95 : 210;
    pm25.push(basePm);
    pm10.push(Math.round(basePm * 1.45));
    co.push(1100);
    no2.push(48);
    so2.push(14);
    o3.push(38);
    pbl.push(isMidday ? 1350 : 280);
    windKmh.push(isMidday ? 11.5 : 4.2);
    rh.push(isMidday ? 48 : 76);
  }

  return {
    aq: {
      hourly: {
        time: times,
        pm10,
        pm2_5: pm25,
        carbon_monoxide: co,
        nitrogen_dioxide: no2,
        sulphur_dioxide: so2,
        ozone: o3
      }
    },
    wx: {
      hourly: {
        time: times,
        boundary_layer_height: pbl,
        wind_speed_10m: windKmh,
        relative_humidity_2m: rh
      }
    }
  };
}

function createMockUpstreamFetch(nowMs) {
  const series = buildMockHourlySeries(nowMs);
  return async (url) => {
    const u = String(url);
    if (u.startsWith('https://geocoding-api.open-meteo.com/')) {
      return new Response(JSON.stringify({
        results: [{
          name: 'Lucknow',
          admin1: 'Uttar Pradesh',
          country_code: 'IN',
          country: 'India',
          latitude: 26.8467,
          longitude: 80.9462,
          population: 2817105
        }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith('https://air-quality-api.open-meteo.com/')) {
      return new Response(JSON.stringify(series.aq), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith('https://api.open-meteo.com/')) {
      return new Response(JSON.stringify(series.wx), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error(`Unexpected upstream URL in E2E test: ${u}`);
  };
}

const MOCK_PLAN_TEMPLATES = Object.freeze({
  en: {
    headlineSuffix: 'smog action plan: use the midday clearing window only.',
    morningNote: 'Morning thermal inversion traps street smoke.',
    morningAction: 'Keep windows shut during morning rush.',
    middayNote: 'Midday mixing height lifts dispersion.',
    middayAction: 'Open opposite windows for 15 min cross-ventilation.',
    eveningNote: 'Evening cooling traps cooking and traffic PM2.5.',
    eveningAction: 'Run kitchen exhaust during evening tadka.',
    priorityAction: 'Wear a snug N95 outdoors and keep DIY purifier running.',
    whatsappSuffix: 'RWA Brief: Air rooms 15 min midday and keep leaf burning stopped.'
  },
  hi: {
    headlineSuffix: 'धुंध योजना: केवल दोपहर में संक्षिप्त वेंटिलेशन करें।',
    morningNote: 'सुबह थर्मल इन्वर्ज़न सक्रिय है।',
    morningAction: 'सुबह खिड़कियाँ बंद रखें।',
    middayNote: 'दोपहर मिश्रण ऊँचाई अधिक है।',
    middayAction: '15 मिनट क्रॉस-वेंटिलेशन करें।',
    eveningNote: 'शाम धुंध परत नीचे आती है।',
    eveningAction: 'तड़का लगाते समय एग्जॉस्ट चलाएँ।',
    priorityAction: 'बाहर जाते समय फिट N95 पहनें।',
    whatsappSuffix: 'RWA संदेश: दोपहर 15 मिनट हवा बदलें और सूखे पत्ते न जलाएँ।'
  }
});

function buildMockPlanOutput(parsed) {
  const tpl = MOCK_PLAN_TEMPLATES[parsed.lang === 'hi' ? 'hi' : 'en'];
  const city = parsed.snapshot?.location?.city || 'Lucknow';
  const focusProfile = parsed.baselinePlan?.profileGuidance?.[0]?.profileId || 'commuter';
  return {
    headlinePlainEnglish: `${city} ${tpl.headlineSuffix}`,
    threeAnchorRoutine: [
      { id: 'morning_shield', conflictNote: tpl.morningNote, actions: [tpl.morningAction] },
      { id: 'midday_flush', conflictNote: tpl.middayNote, actions: [tpl.middayAction] },
      { id: 'evening_lockdown', conflictNote: tpl.eveningNote, actions: [tpl.eveningAction] }
    ],
    profileGuidance: [{ profileId: focusProfile, priorityAction: tpl.priorityAction }],
    whatsappBrief: `${city} ${tpl.whatsappSuffix}`
  };
}

function buildMockChatOutput(parsed) {
  const isHi = parsed.lang === 'hi';
  const naqi = parsed.snapshot?.current?.naqi ?? 300;
  const win = parsed.snapshot?.ventilationWindow?.label || '13:00–15:00 IST';
  return {
    reply: isHi
      ? `लखनऊ में NAQI ${naqi} है; ${win} के बीच 15 मिनट खिड़कियाँ खोलें।`
      : `In Lucknow (NAQI ${naqi}), open windows briefly during ${win} and keep purifier running.`,
    safetyNotice: isHi ? 'शिशुओं को मास्क न पहनाएँ।' : 'Never place masks on infants under 2 years.'
  };
}

function createMockGeminiClient() {
  return {
    interactions: {
      create: async (params) => {
        const parsed = JSON.parse(params.input);
        const payload = parsed.baselinePlan ? buildMockPlanOutput(parsed) : buildMockChatOutput(parsed);
        return { output_text: JSON.stringify(payload) };
      }
    }
  };
}

async function listenEphemeral(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

async function waitForCondition(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('Timed out waiting for E2E UI state transition');
}

describe('VayuMitra End-to-End User Journey (Live Express + JSDOM)', () => {
  let server;
  let baseUrl;

  before(async () => {
    const nowMs = Date.now();
    const env = { GEMINI_API_KEY: 'e2e-mock-gemini-key' };
    const airQualityService = createAirQualityService({
      env,
      now: () => nowMs,
      fetchImpl: createMockUpstreamFetch(nowMs)
    });
    const geminiService = createGeminiService({
      env,
      now: () => nowMs,
      clientFactory: createMockGeminiClient
    });
    const app = createApp({
      env,
      now: () => nowMs,
      airQualityService,
      geminiService,
      aqiLimiter: createSlidingRateLimiter({ windowMs: 60_000, maxRequests: 50 }),
      aiLimiter: createSlidingRateLimiter({ windowMs: 60_000, maxRequests: 50 })
    });
    const started = await listenEphemeral(app);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('completes boot -> Lucknow search -> calibrate -> simulator CR box -> tabs -> /api/plan -> /api/chat -> EN/HI -> .ics & WhatsApp copy', async () => {
    const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    const dom = new JSDOM(html, { url: baseUrl, pretendToBeVisual: true });
    dom.window.__VAYUMITRA_MANUAL_INIT__ = true;

    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevElem = globalThis.Element;
    const prevNode = globalThis.Node;
    const realFetch = globalThis.fetch;
    const origCreateObjectUrl = globalThis.URL.createObjectURL;
    const origRevokeObjectUrl = globalThis.URL.revokeObjectURL;

    let capturedIcsBlob = null;
    let copiedWhatsappText = '';

    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.fetch = (input, init) => {
      const target = new URL(String(input), baseUrl).toString();
      return realFetch(target, init);
    };
    globalThis.URL.createObjectURL = (blob) => {
      capturedIcsBlob = blob;
      return 'blob:e2e-ics';
    };
    globalThis.URL.revokeObjectURL = () => {};
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          copiedWhatsappText = text;
        }
      }
    });

    const { initApp } = await import('../public/js/app.js');
    const doc = dom.window.document;
    const app = initApp(doc);

    try {
      // 1. Boot preset + initial /api/plan sync
      assert.equal(app.state.query.preset, 'delhi-severe');
      assert.match(doc.getElementById('hero-location-city').textContent, /Delhi/);
      await app.syncPlan();
      assert.equal(app.state.planSource, 'gemini');
      assert.match(doc.getElementById('plan-source-badge').textContent, /AI-Personalized Plan/i);

      // 2. Search city "Lucknow" -> live /api/aqi + /api/plan
      const cityInput = doc.getElementById('city-input');
      cityInput.value = 'Lucknow';
      doc.getElementById('city-search-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await waitForCondition(() => doc.getElementById('hero-location-city').textContent.includes('Lucknow') && app.state.planSource === 'gemini');
      assert.equal(app.state.query.city, 'Lucknow');
      assert.match(doc.getElementById('hero-source-tier').textContent, /Open-Meteo/);
      assert.match(doc.getElementById('plan-headline').textContent, /Lucknow/);
      assert.equal(doc.getElementById('tomorrow-window-row').hidden, false);

      // 3. Calibrate local AQI -> 385
      const calInput = doc.getElementById('calibrated-aqi-input');
      calInput.value = '385';
      doc.getElementById('calibration-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await waitForCondition(() => app.state.query.calibratedAqi === 385 && doc.getElementById('clear-calibration-btn').hidden === false);
      assert.match(doc.getElementById('calibration-status').textContent, /Calibrated \(local-naqi\)/);
      const naqiNum = Number(doc.getElementById('hero-naqi').textContent.replace(/[^0-9]/g, ''));
      assert.ok(naqiNum >= 350 && naqiNum <= 420, `Expected calibrated NAQI near 385, got ${naqiNum}`);

      // 4. Adjust household simulator & toggle CR box -> 0ms update + debounced /api/plan sync
      const doseBefore = doc.getElementById('sim-dose-value').textContent;
      const purifierSelect = doc.getElementById('purifier-select');
      purifierSelect.value = 'diy_cr_box';
      purifierSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      const roomRange = doc.getElementById('room-volume-range');
      roomRange.value = '44';
      roomRange.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      const tadkaToggle = doc.getElementById('toggle-tadka');
      tadkaToggle.checked = true;
      tadkaToggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.notEqual(doc.getElementById('sim-dose-value').textContent, doseBefore);
      assert.match(doc.getElementById('cadr-gate-badge').textContent, /Good match/);
      await waitForCondition(() => app.state.planSource === 'gemini' && doc.getElementById('simulator-live').textContent.includes('Updated dose'), 2000);

      // 5. Cycle all 4 tabs and inspect #math-disclosure
      for (const tabId of ['iaq', 'swaps', 'impact', 'routine']) {
        doc.getElementById(`tab-${tabId}`).click();
        assert.equal(doc.getElementById(`tab-${tabId}`).getAttribute('aria-selected'), 'true');
        assert.equal(doc.getElementById(`panel-${tabId}`).hidden, false);
      }
      doc.getElementById('tab-impact').click();
      doc.getElementById('math-disclosure').open = true;
      assert.match(doc.getElementById('math-details-body').textContent, /Steady-state indoor box/);

      // 6. Ask VayuMitra /api/chat conversation
      doc.getElementById('open-copilot-btn').click();
      const dialog = doc.getElementById('copilot-dialog');
      assert.equal(dialog.hasAttribute('open'), true);
      assert.equal(dialog.getAttribute('aria-modal'), 'true');
      doc.getElementById('copilot-input').value = 'Best time to open windows in Lucknow?';
      doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await waitForCondition(() => doc.getElementById('copilot-messages').children.length === 2);
      assert.match(doc.getElementById('copilot-messages').textContent, /In Lucknow/);
      assert.match(doc.getElementById('copilot-messages').textContent, /AI-Personalized Plan/);
      doc.getElementById('close-copilot-btn').click();
      assert.equal(dialog.hasAttribute('open'), false);

      // 7. Switch EN -> HI and verify localized /api/plan sync
      doc.getElementById('lang-hi-btn').click();
      await waitForCondition(() => app.state.plan?.lang === 'hi' && app.state.planSource === 'gemini');
      assert.equal(doc.documentElement.lang, 'hi');
      assert.match(doc.getElementById('plan-headline').textContent, /धुंध योजना/);
      assert.match(doc.getElementById('cadr-gate-badge').textContent, /अनुकूल/);

      // 8. Verify .ics download blob & WhatsApp clipboard copy
      doc.getElementById('download-ics-btn').click();
      assert.ok(capturedIcsBlob, '.ics Blob must be generated');
      assert.equal(capturedIcsBlob.type, 'text/calendar;charset=utf-8');
      const icsText = await capturedIcsBlob.text();
      assert.match(icsText, /BEGIN:VCALENDAR/);
      assert.match(icsText, /BEGIN:VEVENT/);
      assert.match(icsText, /Lucknow/);
      assert.match(icsText, /END:VCALENDAR/);

      doc.getElementById('copy-whatsapp-btn').click();
      await waitForCondition(() => copiedWhatsappText.length > 0);
      assert.match(copiedWhatsappText, /RWA संदेश/);
      assert.equal(doc.getElementById('whatsapp-fallback-wrap').hidden, true);
    } finally {
      app.destroy();
      globalThis.fetch = realFetch;
      globalThis.URL.createObjectURL = origCreateObjectUrl;
      globalThis.URL.revokeObjectURL = origRevokeObjectUrl;
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      globalThis.Element = prevElem;
      globalThis.Node = prevNode;
    }
  });
});
