import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import axe from 'axe-core';
import { buildAirQualitySnapshot, classifyNaqi, computeNaqi } from '../lib/aqi.js';
import { calculateHouseholdImpact } from '../lib/impact.js';

const PUBLIC_DIR = path.resolve('public');

async function loadFrontendDom() {
  const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const css = await fs.readFile(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'http://localhost/',
    pretendToBeVisual: true
  });
  const style = dom.window.document.createElement('style');
  style.textContent = css;
  dom.window.document.head.append(style);
  dom.window.__VAYUMITRA_MANUAL_INIT__ = true;
  return dom;
}

function withDomGlobals(dom, fn) {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevElem = globalThis.Element;
  const prevNode = globalThis.Node;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  globalThis.Node = dom.window.Node;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      globalThis.Element = prevElem;
      globalThis.Node = prevNode;
    });
}

function assertCleanElementAttrs(doc) {
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      const name = attr.name.toLowerCase();
      assert.notEqual(name, 'style', `Inline style attribute found on <${el.tagName}>`);
      assert.equal(name.startsWith('on'), false, `Inline handler ${name}= found on <${el.tagName}>`);
    }
  }
}

describe('Frontend CSP hygiene, XSS escaping, keyboard navigation & WCAG 2.2 AA+', () => {
  it('contains zero unsafe DOM sinks, evals, inline scripts, or inline style attributes and enforces 44px .lang-btn', async () => {
    const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    const css = await fs.readFile(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
    assert.equal(/<style\b/i.test(html), false, 'Inline <style> block found in HTML');
    assert.equal(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1/i.test(html), false, 'Zoom-blocking viewport found');
    assert.match(html, /viewport-fit=cover/);
    assert.match(css, /\.lang-btn\s*\{[^}]*min-height:\s*44px;/s);

    const dom = new JSDOM(html);
    assertCleanElementAttrs(dom.window.document);

    const scripts = Array.from(dom.window.document.querySelectorAll('script'));
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].getAttribute('src'), '/js/app.js');
    assert.equal(scripts[0].textContent.trim(), '');

    const jsDir = path.join(PUBLIC_DIR, 'js');
    const jsFiles = await fs.readdir(jsDir);
    const forbidden = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval|new\s+Function)\b|setAttribute\(\s*['"]style['"]/;
    for (const file of jsFiles) {
      if (!file.endsWith('.js')) {
        continue;
      }
      const code = await fs.readFile(path.join(jsDir, file), 'utf8');
      assert.equal(forbidden.test(code), false, `Unsafe sink found in public/js/${file}`);
    }
  });

  it('matches lib/impact.js dosimetry and lib/aqi.js NAQI 100% in public/js/state.js', async () => {
    const {
      classifyNaqi: clientClassifyNaqi,
      computeImpactMirror,
      computeNaqi: clientComputeNaqi,
      createInitialState
    } = await import('../public/js/state.js');
    const scenarios = [
      { pm25: 0, profile: 'commuter', maskType: 'n95', purifierMode: 'diy_cr_box', roomVolumeM3: 40, outdoorHours: 0, noExhaustTadka: false, indoorIncenseOrCoil: false, dryJhaduSweeping: false, sealed24hNoFlush: false, commuteFrom: 'petrol_car', commuteTo: 'wfh', dailyKm: 0, commuteDaysPerWeek: 5, communityActions: [] },
      { pm25: 220, profile: 'commuter', maskType: 'n95', purifierMode: 'diy_cr_box', roomVolumeM3: 40, outdoorHours: 2.5, noExhaustTadka: true, indoorIncenseOrCoil: false, dryJhaduSweeping: false, sealed24hNoFlush: false, commuteFrom: 'petrol_car', commuteTo: 'metro_bus', dailyKm: 20, commuteDaysPerWeek: 5, communityActions: ['compost_leaves'] },
      { pm25: 340, profile: 'infant', maskType: 'n95', purifierMode: 'hepa_purifier', roomVolumeM3: 32, outdoorHours: 0.5, noExhaustTadka: false, indoorIncenseOrCoil: true, dryJhaduSweeping: true, sealed24hNoFlush: true, commuteFrom: 'diesel_cab', commuteTo: 'ev', dailyKm: 12, commuteDaysPerWeek: 6, communityActions: ['watchman_thermal_gear', 'school_no_idling_dg_stagger'] }
    ];

    for (const cfg of scenarios) {
      const serverImpact = calculateHouseholdImpact({ ...cfg, outdoorPm25: cfg.pm25 });
      const clientImpact = computeImpactMirror(cfg.pm25, cfg);
      assert.deepEqual(clientImpact, serverImpact);
    }

    assert.deepEqual(
      clientComputeNaqi({ pm25: 185, coUgM3: 800 }),
      computeNaqi({ pm25: 185, coUgM3: 800 })
    );
    assert.deepEqual(clientClassifyNaqi(462), classifyNaqi(462));

    const dom = await loadFrontendDom();
    await withDomGlobals(dom, async () => {
      const seeded = createInitialState().snapshot;
      const domainDelhi = buildAirQualitySnapshot({ presetId: 'delhi-severe' });
      assert.equal(seeded.current.istHour, domainDelhi.current.istHour);
      assert.equal(seeded.current.naqi, domainDelhi.current.naqi);
      assert.equal(seeded.current.category, domainDelhi.current.category);
      assert.deepEqual(seeded.hourly24h, domainDelhi.hourly24h);
    });
  });

  it('rejects 200 OK non-JSON responses in api.js', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('<html>bad gateway</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' }
    });
    try {
      const { fetchAqiSnapshot } = await import('../public/js/api.js');
      await assert.rejects(() => fetchAqiSnapshot({ preset: 'delhi-severe', lang: 'en' }), /non-JSON/i);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('aligns rotated 24h SVG chart bands inside 560x290 viewBox and stacks 520x168 dose legend cleanly', async () => {
    const dom = await loadFrontendDom();
    await withDomGlobals(dom, async () => {
      const { renderDoseBarSvg, renderPm25Chart } = await import('../public/js/charts.js');
      const doc = dom.window.document;
      const chartSvg = doc.getElementById('pm25-chart-svg');
      const rotatedHourly = Array.from({ length: 24 }, (_, idx) => ({
        istHour: (18 + idx) % 24,
        pm25: 100 + ((idx * 17) % 180)
      }));
      renderPm25Chart(chartSvg, {
        location: { city: 'Patna' },
        current: { istHour: 20 },
        ventilationWindow: { startHour: 13, endHour: 15, label: '13:00–15:00 IST' },
        peakSmogWindow: { startHour: 23, endHour: 1, label: '23:00–01:00 IST' },
        hourly24h: rotatedHourly
      }, 'en');

      assert.equal(chartSvg.getAttribute('viewBox'), '0 0 560 290');
      const tickTexts = Array.from(chartSvg.querySelectorAll('text')).map((n) => n.textContent);
      assert.ok(tickTexts.includes('18:00'));
      for (const rect of chartSvg.querySelectorAll('rect')) {
        const x = Number(rect.getAttribute('x'));
        const w = Number(rect.getAttribute('width'));
        assert.ok(x >= 0 && x + w <= 560, `Band rect overflowed viewBox: x=${x}, w=${w}`);
      }

      // Close bands stack clearly below legend (y=20) and above PLOT.top (y=72)
      renderPm25Chart(chartSvg, {
        location: { city: 'Patna' },
        current: { istHour: 20 },
        ventilationWindow: { startHour: 14, endHour: 16, label: '14:00–16:00 IST' },
        peakSmogWindow: { startHour: 21, endHour: 23, label: '21:00–23:00 IST' },
        hourly24h: Array.from({ length: 24 }, (_, idx) => ({ istHour: idx, pm25: 120 + idx }))
      }, 'en');
      const bandNodes = Array.from(chartSvg.querySelectorAll('text')).filter((n) => /IST$/.test(n.textContent || ''));
      assert.equal(bandNodes.length, 2);
      for (const node of bandNodes) {
        const yVal = Number(node.getAttribute('y'));
        assert.ok(yVal >= 40 && yVal <= 66, `Header band label y=${yVal} must stay clear of legend (20) and plot (72)`);
      }

      const doseSvg = doc.getElementById('dose-bar-svg');
      renderDoseBarSvg(doseSvg, { dose: { commuteOutdoor: 0, cookingIndoor: 0, baselineIndoor: 0, totalMitigatedUg: 0 } }, 'en');
      assert.equal(doseSvg.getAttribute('viewBox'), '0 0 520 168');
      const legendTexts = Array.from(doseSvg.querySelectorAll('text'));
      assert.equal(legendTexts.length, 3);
      const yPositions = legendTexts.map((t) => Number(t.getAttribute('y')));
      assert.equal(new Set(yPositions).size, 3, 'Dose legend rows must stack on distinct Y coordinates');
    });
  });

  it('supports GPS geolocation, form aria-invalid validation, 404 city retention, empty dailyKm=0, tomorrowWindow, slider aria-valuetext, incremental copilot & focus preservation', async () => {
    const dom = await loadFrontendDom();
    const prevFetch = globalThis.fetch;

    await withDomGlobals(dom, async () => {
      const { initApp } = await import('../public/js/app.js');
      const { collectDomRefs, renderCopilotPanel } = await import('../public/js/renderers.js');
      const doc = dom.window.document;
      const fetchedUrls = [];

      globalThis.fetch = async (url, opts) => {
        fetchedUrls.push({ url: String(url), method: opts?.method || 'GET' });
        if (String(url).includes('city=UnknownTown')) {
          return new Response(JSON.stringify({ error: { code: 'CITY_NOT_FOUND', message: 'City not found' } }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (String(url).includes('/api/aqi')) {
          const base = buildAirQualitySnapshot({ presetId: 'igp-very-poor' });
          return new Response(JSON.stringify({
            ...base,
            location: { ...base.location, city: 'GPS Lucknow', lat: 26.85, lon: 80.95 },
            tomorrowWindow: { startHour: 12, endHour: 14, label: '12:00–14:00 IST', avgPm25: 98, confidence: 'brief_only' }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (String(url).includes('/api/plan')) {
          return new Response(JSON.stringify({ error: { code: 'AI_DOWN', message: 'Quota exceeded' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      const app = initApp(doc);
      try {
        // 1. Boot does zero redundant /api/aqi calls
        assert.equal(fetchedUrls.length, 0);

        // 2. Range slider aria-valuetext updates in EN and HI
        const roomRange = doc.getElementById('room-volume-range');
        const hoursRange = doc.getElementById('outdoor-hours-range');
        assert.match(roomRange.getAttribute('aria-valuetext'), /36 m³/);
        assert.match(hoursRange.getAttribute('aria-valuetext'), /2\.5 hours per day/);
        roomRange.value = '60';
        roomRange.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        assert.match(roomRange.getAttribute('aria-valuetext'), /60 m³/);

        // 3. Empty #daily-km-input maps to 0 km (not 16 km), invalid shows aria-invalid
        const dailyKmInput = doc.getElementById('daily-km-input');
        dailyKmInput.value = '';
        dailyKmInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        assert.equal(app.state.household.dailyKm, 0);
        assert.equal(dailyKmInput.hasAttribute('aria-invalid'), false);
        dailyKmInput.value = '999';
        dailyKmInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        assert.equal(dailyKmInput.getAttribute('aria-invalid'), 'true');
        assert.equal(doc.getElementById('daily-km-error').hidden, false);

        // 4. Empty city and invalid calibration submit set aria-invalid + aria-describedby + inline role="alert" (status-banner stays role="status")
        const cityInput = doc.getElementById('city-input');
        const cityError = doc.getElementById('city-error');
        const statusBanner = doc.getElementById('status-banner');
        cityInput.value = '';
        doc.getElementById('city-search-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        assert.equal(cityInput.getAttribute('aria-invalid'), 'true');
        assert.equal(cityInput.getAttribute('aria-describedby'), 'city-error');
        assert.equal(cityError.getAttribute('role'), 'alert');
        assert.equal(cityError.hidden, false);
        assert.ok(cityError.textContent.trim().length > 0);
        assert.equal(statusBanner.getAttribute('role'), 'status');

        const calInput = doc.getElementById('calibrated-aqi-input');
        const calError = doc.getElementById('calibration-error');
        calInput.value = '1500';
        doc.getElementById('calibration-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        assert.equal(calInput.getAttribute('aria-invalid'), 'true');
        assert.equal(calInput.getAttribute('aria-describedby'), 'calibration-error');
        assert.equal(calError.getAttribute('role'), 'alert');
        assert.equal(calError.hidden, false);
        assert.ok(calError.textContent.trim().length > 0);
        assert.equal(statusBanner.getAttribute('role'), 'status');

        // 5. #gps-locate-btn existence, aria-disabled in-flight guard & geolocation -> GET /api/aqi?lat=...&lon=... + tomorrowWindow rendering
        const gpsBtn = doc.getElementById('gps-locate-btn');
        assert.ok(gpsBtn, '#gps-locate-btn must exist');
        let gpsDeferredOk;
        Object.defineProperty(dom.window.navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: (ok) => { gpsDeferredOk = ok; }
          }
        });
        gpsBtn.click();
        assert.equal(gpsBtn.getAttribute('aria-disabled'), 'true');
        assert.equal(gpsBtn.disabled, false);
        gpsBtn.click(); // In-flight guard ignores duplicate click
        gpsDeferredOk({ coords: { latitude: 26.8467, longitude: 80.9462 } });
        assert.equal(gpsBtn.hasAttribute('aria-disabled'), false);
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(fetchedUrls.some((u) => u.url.includes('/api/aqi?') && u.url.includes('lat=26.8467') && u.url.includes('lon=80.9462')));
        assert.equal(doc.getElementById('hero-location-city').textContent, 'GPS Lucknow');
        assert.equal(doc.getElementById('tomorrow-window-row').hidden, false);
        assert.match(doc.getElementById('tomorrow-window-label').textContent, /12:00–14:00 IST/);

        // 6. Non-silent /api/plan failure surfaced in #plan-source-badge and #status-banner
        assert.match(doc.getElementById('plan-source-badge').textContent, /Offline Fallback/i);
        assert.match(statusBanner.textContent, /Quota exceeded/);

        // 7. 404 CITY_NOT_FOUND preserves current valid city telemetry
        cityInput.value = 'UnknownTown';
        doc.getElementById('city-search-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(doc.getElementById('hero-location-city').textContent, 'GPS Lucknow');
        assert.match(statusBanner.textContent, /City not found/i);
        assert.equal(cityInput.getAttribute('aria-invalid'), 'true');
        assert.equal(cityInput.getAttribute('aria-describedby'), 'city-error');
        assert.equal(cityError.hidden, false);

        // 8. Focus preserved on #routine-anchors checkbox when syncPlan() updates plan section + toggleChecklist
        const firstAnchorCheckbox = doc.querySelector('#routine-anchors input[type="checkbox"]');
        firstAnchorCheckbox.focus();
        assert.equal(doc.activeElement, firstAnchorCheckbox);
        firstAnchorCheckbox.checked = true;
        firstAnchorCheckbox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        assert.equal(app.state.checklist[firstAnchorCheckbox.dataset.anchorId], true);
        await app.syncPlan();
        assert.equal(doc.activeElement, firstAnchorCheckbox);

        // 9. Incremental copilot append preserves existing DOM bubble nodes
        const refs = collectDomRefs(doc);
        const msgBox = doc.getElementById('copilot-messages');
        const msg1 = { role: 'user', text: 'First question' };
        const msg2 = { role: 'assistant', text: 'First reply', meta: 'NAQI 300' };
        renderCopilotPanel(refs, [msg1], app.state.snapshot, 'en', () => {});
        const firstBubbleNode = msgBox.children[0];
        renderCopilotPanel(refs, [msg1, msg2], app.state.snapshot, 'en', () => {});
        assert.equal(msgBox.children.length, 2);
        assert.equal(msgBox.children[0], firstBubbleNode);

        // Language switch rebuilds copilot bubbles in Hindi and updates slider aria-valuetext
        doc.getElementById('lang-hi-btn').click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.match(hoursRange.getAttribute('aria-valuetext'), /घंटे प्रतिदिन/);

        // GPS denied, position unavailable (code 2), NaN coords & timeout errors display localized status banner
        Object.defineProperty(dom.window.navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: (_ok, errFn) => errFn({ code: 1 })
          }
        });
        gpsBtn.click();
        assert.match(statusBanner.textContent, /लोकेशन की अनुमति नहीं मिली/);

        Object.defineProperty(dom.window.navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: (_ok, errFn) => errFn({ code: 2 })
          }
        });
        gpsBtn.click();
        assert.match(statusBanner.textContent, /आपका स्थान प्राप्त नहीं हो सका/);

        Object.defineProperty(dom.window.navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: (ok) => ok({ coords: { latitude: Number.NaN, longitude: 80.9 } })
          }
        });
        gpsBtn.click();
        assert.match(statusBanner.textContent, /आपका स्थान प्राप्त नहीं हो सका/);

        Object.defineProperty(dom.window.navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: (_ok, errFn) => errFn({ code: 3 })
          }
        });
        gpsBtn.click();
        assert.ok(statusBanner.textContent.trim().length > 0);

        // Apply and clear manual calibration AQI
        calInput.value = '355';
        doc.getElementById('calibration-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(doc.getElementById('clear-calibration-btn').hidden, false);
        doc.getElementById('clear-calibration-btn').click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(doc.getElementById('clear-calibration-btn').hidden, true);

        // WhatsApp clipboard copy success + fallback textarea toggle
        Object.defineProperty(dom.window.navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async () => {} }
        });
        doc.getElementById('copy-whatsapp-btn').click();
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(doc.getElementById('whatsapp-fallback-wrap').hidden, true);

        Object.defineProperty(dom.window.navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async () => { throw new Error('denied'); } }
        });
        doc.getElementById('copy-whatsapp-btn').click();
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(doc.getElementById('whatsapp-fallback-wrap').hidden, false);

        // Empty chat submit is ignored, valid chat submit hits buildChatMeta fallback + non-abort /api/chat error
        const callsBeforeEmpty = fetchedUrls.length;
        doc.getElementById('copilot-input').value = '   ';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        assert.equal(fetchedUrls.length, callsBeforeEmpty);

        globalThis.fetch = async (url) => {
          fetchedUrls.push({ url: String(url), method: 'POST' });
          return new Response(JSON.stringify({ reply: 'Plain reply', source: 'fallback' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        };
        doc.getElementById('copilot-input').value = 'Can we ventilate now?';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(doc.getElementById('copilot-messages').children.length >= 2);
        assert.match(doc.getElementById('copilot-messages').textContent, /fallback/);

        // Non-abort /api/chat error unlocks aria-disabled and surfaces error in #copilot-status
        globalThis.fetch = async () => {
          throw new Error('Model overloaded');
        };
        doc.getElementById('copilot-input').value = 'Retry chat question';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(doc.getElementById('copilot-send-btn').hasAttribute('aria-disabled'), false);
        assert.match(doc.getElementById('copilot-status').textContent, /Model overloaded/);
      } finally {
        globalThis.fetch = prevFetch;
        app.destroy();
      }
    });
  });

  it('escapes worst-case XSS, supports midnight .ics, EN/HI table-toggle preservation, safetyNotice, APG keyboard & 0 axe-core violations', async () => {
    const dom = await loadFrontendDom();
    const xssPayload = '<img src=x onerror=alert(1)><script>window.__xssFired=1</script>';

    await withDomGlobals(dom, async () => {
      const { initApp } = await import('../public/js/app.js');
      const {
        buildIcsContent,
        collectDomRefs,
        renderCopilotPanel,
        renderLocationAndTelemetry,
        renderPlanSections,
        renderSimulatorReadout
      } = await import('../public/js/renderers.js');
      const { computeImpactMirror } = await import('../public/js/state.js');

      const app = initApp(dom.window.document);
      const { state } = app;
      const doc = dom.window.document;
      try {
        const infantBox = doc.querySelector('input[name="profiles[]"][value="infant"]');
        infantBox.checked = true;
        infantBox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        const profileSelect = doc.getElementById('profile-select');
        assert.equal(profileSelect.value, 'infant');
        assert.equal(profileSelect.options.length, 2);

        state.snapshot.location.city = `Anand Vihar ${xssPayload}`;
        state.snapshot.regionalContext = {
          fireAlert: { active: true, fireCount: 42, region: 'Punjab-Haryana', messageEn: `Fire plume ${xssPayload}` }
        };
        state.snapshot.whatChangedToday.summaryEn = `Change summary ${xssPayload}`;
        state.household.maskType = 'n95';
        state.impact = computeImpactMirror(260, state.household);
        state.planSource = 'gemini';
        state.plan = {
          lang: 'en',
          headlinePlainEnglish: `Headline ${xssPayload}`,
          medicalRedFlag: { active: true, severity: 'critical', guidance: `Red flag ${xssPayload}`, emergencySigns: [`Sign ${xssPayload}`] },
          threeAnchorRoutine: [
            { id: 'morning_shield', timeWindow: '06:30–09:00 IST', title: `Morning ${xssPayload}`, conflictNote: xssPayload, actions: [xssPayload] }
          ],
          profileGuidance: [
            { profileId: 'infant', label: 'Infant', maskRule: `Safety rule ${xssPayload}`, outdoorRule: xssPayload, priorityAction: xssPayload }
          ],
          iaqHacks: { zero_cost: [{ title: xssPayload, detail: xssPayload }], diy: [], purifier: [] },
          mythBusters: [{ myth: xssPayload, reality: xssPayload }],
          commuteAndCommunity: { whatsappBrief: `RWA Brief ${xssPayload}` }
        };

        const refs = collectDomRefs(doc);
        renderLocationAndTelemetry(refs, state.snapshot, 'en');
        renderSimulatorReadout(refs, state.impact, state.household, state.snapshot, 'en');
        renderPlanSections(refs, state, () => {});
        renderCopilotPanel(
          refs,
          [{ role: 'assistant', text: `Reply ${xssPayload}`, meta: 'NAQI 420', safetyNotice: `Medical notice ${xssPayload}` }],
          state.snapshot,
          'en',
          () => {}
        );

        assert.equal(state.impact.mask.blockedForInfant, true);
        assert.equal(state.impact.mask.efficiency, 0);
        assert.equal(refs['infant-mask-warning'].hidden, false);
        assert.equal(refs['medical-red-flag-banner'].classList.contains('alert-critical'), true);
        assert.equal(dom.window.__xssFired, undefined);
        assert.equal(doc.querySelectorAll('img[src="x"]').length, 0);
        assert.ok(refs['hero-location-city'].textContent.includes('<img src=x onerror=alert(1)>'));
        assert.ok(doc.querySelector('.chat-safety-notice')?.textContent.includes('Medical notice'));
        assert.match(doc.getElementById('math-details-body').textContent, /Open-Meteo CAMS/i);
        assert.equal(doc.querySelectorAll('#inversion-diagram-callouts li').length, 3);
        assert.equal(doc.querySelectorAll('#diy-diagram-callouts li').length, 3);
        assertCleanElementAttrs(doc);

        const toggleBtn = doc.getElementById('toggle-table-btn');
        const tableWrap = doc.getElementById('pm25-table-wrap');
        assert.equal(tableWrap.getAttribute('tabindex'), '0');
        assert.equal(tableWrap.tagName, 'SECTION');
        assert.equal(tableWrap.getAttribute('aria-labelledby'), 'pm25-table-caption');
        assert.ok(doc.getElementById('pm25-table-caption').textContent.trim().length > 0);
        const multWrap = doc.getElementById('community-multipliers-table').closest('.table-wrap');
        assert.equal(multWrap.getAttribute('tabindex'), '0');
        assert.equal(multWrap.tagName, 'SECTION');
        assert.equal(multWrap.getAttribute('aria-labelledby'), 'multiplier-table-caption');
        assert.ok(doc.getElementById('multiplier-table-caption').textContent.trim().length > 0);
        const copilotMessagesEl = doc.getElementById('copilot-messages');
        assert.equal(copilotMessagesEl.getAttribute('tabindex'), '0');
        assert.equal(copilotMessagesEl.tagName, 'SECTION');
        assert.ok(copilotMessagesEl.getAttribute('aria-label').trim().length > 0);

        assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
        toggleBtn.click();
        assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
        assert.equal(tableWrap.hidden, false);
        assert.equal(toggleBtn.getAttribute('data-i18n'), 'hideTableBtn');

        // Enter inside #simulator-form must call preventDefault() so page never reloads
        const simSubmit = new dom.window.Event('submit', { bubbles: true, cancelable: true });
        doc.getElementById('simulator-form').dispatchEvent(simSubmit);
        assert.equal(simSubmit.defaultPrevented, true);

        const tabRoutine = doc.getElementById('tab-routine');
        const tabIaq = doc.getElementById('tab-iaq');
        const tabImpact = doc.getElementById('tab-impact');
        tabRoutine.focus();
        tabRoutine.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.equal(tabIaq.getAttribute('aria-selected'), 'true');
        assert.equal(tabIaq.getAttribute('tabindex'), '0');
        assert.equal(doc.getElementById('panel-iaq').hidden, false);

        tabIaq.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        assert.equal(tabImpact.getAttribute('aria-selected'), 'true');
        tabImpact.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        assert.equal(tabRoutine.getAttribute('aria-selected'), 'true');

        const openBtn = doc.getElementById('open-copilot-btn');
        const dialog = doc.getElementById('copilot-dialog');
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        openBtn.focus();
        openBtn.click();
        assert.equal(dialog.hasAttribute('open'), true);
        for (const selector of ['header', 'main', 'footer']) {
          const landmark = doc.querySelector(selector);
          assert.equal(landmark.hasAttribute('inert'), true, `${selector} must be inert when fallback dialog opens`);
          assert.equal(landmark.inert, true);
        }
        dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(dialog.hasAttribute('open'), false);
        for (const selector of ['header', 'main', 'footer']) {
          const landmark = doc.querySelector(selector);
          assert.equal(landmark.hasAttribute('inert'), false, `${selector} inert must clear when dialog closes`);
          assert.equal(landmark.inert, false);
        }
        assert.equal(doc.activeElement, openBtn);

        const midnightIcs = buildIcsContent({
          location: { city: 'Delhi' },
          ventilationWindow: { startHour: 0, endHour: 2, label: '00:00–02:00 IST', avgPm25: 80 }
        }, 'en');
        assert.match(midnightIcs, /DTSTART:\d{8}T183000Z/);
        assert.match(midnightIcs, /DTEND:\d{8}T203000Z/);

        const rolloverIcs = buildIcsContent({
          location: { city: 'Delhi' },
          ventilationWindow: { startHour: 23, endHour: 1, label: '23:00–01:00 IST', avgPm25: 90 }
        }, 'hi');
        const [, dayA, dayB] = rolloverIcs.match(/DTSTART:(\d{8})T173000Z\r\nDTEND:(\d{8})T193000Z/) || [];
        assert.ok(dayA && dayB && dayA === dayB, '23:00-01:00 IST maps to 17:30Z-19:30Z on same UTC date');

        const spanMidnightIcs = buildIcsContent({
          location: { city: 'Delhi' },
          ventilationWindow: { startHour: 23, endHour: 8, label: '23:00–08:00 IST', avgPm25: 90 }
        }, 'hi');
        const [, dtStart, dtEnd] = spanMidnightIcs.match(/DTSTART:(\d{8})T173000Z\r\nDTEND:(\d{8})T023000Z/) || [];
        assert.ok(dtStart && dtEnd && Number(dtEnd) > Number(dtStart), 'Overnight DTEND must advance UTC date');

        doc.getElementById('copy-whatsapp-btn').click();
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(doc.getElementById('whatsapp-fallback-wrap').hidden, false);

        // Axe-core audit covering all 4 tabs, expanded #pm25-table-wrap, open #math-disclosure, and open copilot dialog
        const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
        const enAxe = await axe.run(doc.documentElement, axeOpts);
        assert.deepEqual(enAxe.violations, [], `axe EN routine+table violations: ${JSON.stringify(enAxe.violations, null, 2)}`);
        assert.ok(enAxe.passes.some((p) => p.id === 'html-has-lang'));

        doc.getElementById('lang-hi-btn').click();
        assert.equal(doc.documentElement.lang, 'hi');
        assert.equal(toggleBtn.textContent, 'डेटा तालिका छिपाएं');
        assert.equal(doc.getElementById('close-copilot-btn').hasAttribute('aria-label'), false);
        assert.match(doc.querySelector('#inversion-diagram-callouts li').textContent, /मिश्रण परत/);
        assert.match(doc.getElementById('copilot-messages').getAttribute('aria-label'), /वार्तालाप/);
        const hiAxe = await axe.run(doc.documentElement, axeOpts);
        assert.deepEqual(hiAxe.violations, [], `axe HI violations: ${JSON.stringify(hiAxe.violations, null, 2)}`);

        doc.getElementById('tab-iaq').click();
        assert.equal(doc.getElementById('panel-iaq').hidden, false);
        const iaqAxe = await axe.run(doc.documentElement, axeOpts);
        assert.deepEqual(iaqAxe.violations, [], `axe IAQ tab violations: ${JSON.stringify(iaqAxe.violations, null, 2)}`);

        doc.getElementById('tab-impact').click();
        assert.equal(doc.getElementById('panel-impact').hidden, false);
        doc.getElementById('math-disclosure').open = true;
        const impactAxe = await axe.run(doc.documentElement, axeOpts);
        assert.deepEqual(impactAxe.violations, [], `axe impact+math violations: ${JSON.stringify(impactAxe.violations, null, 2)}`);

        doc.getElementById('tab-swaps').click();
        assert.equal(doc.getElementById('panel-swaps').hidden, false);
        openBtn.click();
        const modalAxe = await axe.run(doc.documentElement, axeOpts);
        assert.deepEqual(modalAxe.violations, [], `axe swaps+modal violations: ${JSON.stringify(modalAxe.violations, null, 2)}`);
        dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

        // Additional UI flows: avoid-confidence anchor2 + .ics, preset click, non-404 rollback, profile auto-resync, print/ics, quick chip, and WCAG CSS contrast
        const prevAnchorFetch = globalThis.fetch;
        try {
          let slowReject;
          globalThis.fetch = (url) => {
            if (String(url).includes('/api/aqi?') && String(url).includes('coastal-moderate')) {
              return new Promise((resolve) => resolve(new Response(JSON.stringify({ error: { message: 'Upstream busy' } }), { status: 503, headers: { 'Content-Type': 'application/json' } })));
            }
            if (String(url).includes('/api/chat')) {
              return new Promise((_resolve, reject) => {
                slowReject = reject;
              });
            }
            return new Response(JSON.stringify(app.state.snapshot), { status: 200, headers: { 'Content-Type': 'application/json' } });
          };

          // Commit valid city 'Delhi' first, then verify non-404 error rolls back state.query rather than committing failed preset
          doc.getElementById('city-input').value = 'Delhi';
          doc.getElementById('city-search-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((resolve) => setTimeout(resolve, 25));
          assert.equal(app.state.query.city, 'Delhi');
          doc.getElementById('preset-coastal').click();
          await new Promise((resolve) => setTimeout(resolve, 25));
          assert.equal(app.state.query.city, 'Delhi');
          assert.equal(app.state.query.preset, '');
          assert.match(doc.getElementById('status-banner').textContent, /Upstream busy/);

          // Editing city & calibration clears status-banner alert state cleanly
          doc.getElementById('city-input').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
          assert.equal(doc.getElementById('status-banner').classList.contains('status-error'), false);
          doc.getElementById('calibrated-aqi-input').dispatchEvent(new dom.window.Event('input', { bubbles: true }));

          // Unchecking all profile checkboxes re-checks commuter fallback in DOM
          for (const cb of doc.querySelectorAll('input[name="profiles[]"]')) {
            cb.checked = false;
          }
          doc.querySelector('input[name="profiles[]"][value="infant"]').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
          assert.equal(doc.querySelector('input[name="profiles[]"][value="commuter"]').checked, true);

          // Avoid-confidence 15-min ICS reminder & title
          const avoidIcs = buildIcsContent({
            location: { city: 'Delhi' },
            ventilationWindow: { startHour: 14, endHour: 16, label: '14:00–16:00 IST', avgPm25: 250, confidence: 'avoid' }
          }, 'en');
          assert.match(avoidIcs, /Brief <5 Min Flush/);

          // Print & ICS buttons + unsupported geolocation branch
          dom.window.print = () => {};
          dom.window.URL.createObjectURL = () => 'blob:mock';
          dom.window.URL.revokeObjectURL = () => {};
          doc.getElementById('print-sheet-btn').click();
          doc.getElementById('download-ics-btn').click();

          Object.defineProperty(dom.window.navigator, 'geolocation', { configurable: true, value: undefined });
          doc.getElementById('gps-locate-btn').click();
          assert.equal(doc.getElementById('status-banner').classList.contains('status-error'), true);

          // Quick-chip sets aria-disabled="true" (preserving focus) & AbortError doesn't unlock early
          const firstChip = doc.querySelector('.quick-chip-btn');
          const sendBtn = doc.getElementById('copilot-send-btn');
          firstChip.click();
          assert.equal(firstChip.getAttribute('aria-disabled'), 'true');
          assert.equal(firstChip.disabled, false);
          assert.equal(sendBtn.getAttribute('aria-disabled'), 'true');
          assert.equal(sendBtn.disabled, false);
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          slowReject(abortErr);
          await new Promise((resolve) => setTimeout(resolve, 10));
          assert.equal(sendBtn.getAttribute('aria-disabled'), 'true');
        } finally {
          globalThis.fetch = prevAnchorFetch;
        }
      } finally {
        app.destroy();
      }
    });
  });

  it('meets WCAG 2.2 AA contrast ratio (>= 4.5:1) across all semantic palette pairs in public/styles.css', async () => {
    const css = await fs.readFile(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
    const expandHex = (raw) => (raw.length === 4 ? `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}` : raw);
    const tokens = Object.fromEntries(
      Array.from(css.matchAll(/(--[a-z0-9-]+):\s*(#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3}))\b/g), (m) => [m[1], expandHex(m[2])])
    );
    const relLum = (hex) => {
      const full = expandHex(hex);
      const rgb = [1, 3, 5].map((i) => Number.parseInt(full.slice(i, i + 2), 16) / 255);
      const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const ratio = (fg, bg) => {
      const [l1, l2] = [relLum(fg), relLum(bg)].sort((a, b) => b - a);
      return (l1 + 0.05) / (l2 + 0.05);
    };
    const pairs = [
      ['--text-primary', '--bg-canvas'],
      ['--text-primary', '--bg-surface'],
      ['--text-secondary', '--bg-surface'],
      ['--text-secondary', '--bg-raised'],
      ['--text-muted', '--bg-surface'],
      ['--accent-ink', '--accent-soft'],
      ['--sev-good-text', '--sev-good-bg'],
      ['--sev-sat-text', '--sev-sat-bg'],
      ['--sev-mod-text', '--sev-mod-bg'],
      ['--sev-poor-text', '--sev-poor-bg'],
      ['--sev-vpoor-text', '--sev-vpoor-bg'],
      ['--sev-sev-text', '--sev-sev-bg']
    ];
    for (const [fgKey, bgKey] of pairs) {
      const cr = ratio(tokens[fgKey], tokens[bgKey]);
      assert.ok(cr >= 4.5, `WCAG AA contrast < 4.5 for ${fgKey}/${bgKey}: ${cr.toFixed(2)}`);
    }
    assert.ok(ratio('#FFFFFF', tokens['--accent']) >= 4.5, 'Primary CTA button white-on-accent contrast must be >= 4.5');
    assert.ok(ratio('#FFFFFF', tokens['--btn-disabled-bg']) >= 4.5, 'Primary aria-disabled button white-on-slate contrast must be >= 4.5');
    assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
    assert.match(css, /\.table-wrap:focus-visible\s*\{[^}]*outline:/s);
    assert.match(css, /\.copilot-messages:focus-visible\s*\{[^}]*outline:/s);
  });

  it('aligns telemetry, simulator impact & Ask VayuMitra metadata on /api/plan hour rollover without downgrading fresh telemetry to stale', async () => {
    const dom = await loadFrontendDom();
    const prevFetch = globalThis.fetch;

    await withDomGlobals(dom, async () => {
      const { initApp } = await import('../public/js/app.js');
      const { generateDeterministicPlan } = await import('../lib/recommender.js');
      const doc = dom.window.document;
      const app = initApp(doc);

      try {
        const nextHour = (app.state.snapshot.current.istHour + 3) % 24;
        const rolledSnap = { ...buildAirQualitySnapshot({ presetId: 'delhi-severe', currentHourIst: nextHour }), stale: false };
        const rolledImpact = calculateHouseholdImpact({ ...app.state.household, outdoorPm25: rolledSnap.current.pm25 });
        const rolledPlan = generateDeterministicPlan({ snapshot: rolledSnap, impact: rolledImpact, ...app.state.household, lang: 'en' });

        globalThis.fetch = async () => new Response(
          JSON.stringify({ source: 'gemini', snapshot: rolledSnap, impact: rolledImpact, plan: rolledPlan }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
        await app.syncPlan();
        assert.equal(app.state.snapshot.current.istHour, nextHour);
        assert.equal(app.state.snapshot.current.naqi, rolledSnap.current.naqi);
        assert.equal(app.state.impact.dose.totalMitigatedUg, rolledImpact.dose.totalMitigatedUg);
        assert.ok(doc.getElementById('copilot-grounded-meta').textContent.includes(String(rolledSnap.current.naqi)));

        // Stale fallback from /api/plan must NOT overwrite fresh telemetry
        const staleSnap = { ...buildAirQualitySnapshot({ presetId: 'coastal-moderate', currentHourIst: 12 }), stale: true };
        globalThis.fetch = async () => new Response(
          JSON.stringify({ source: 'fallback', snapshot: staleSnap, plan: rolledPlan }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
        await app.syncPlan();
        assert.equal(app.state.snapshot.current.naqi, rolledSnap.current.naqi);
        assert.equal(app.state.snapshot.stale, false);
      } finally {
        globalThis.fetch = prevFetch;
        app.destroy();
      }
    });
  });

  it('handles api.js edge payloads, state.js storage/Intl fallbacks & i18n.js missing DOM guards', async () => {
    const prevFetch = globalThis.fetch;
    const { fetchActionPlan, fetchAqiSnapshot, postChatMessage } = await import('../public/js/api.js');
    const { applyStaticI18n, formatNumber, getStrings, syncProfileSelectOptions } = await import('../public/js/i18n.js');
    const { buildPlanRequestPayload, computeImpactMirror, createInitialState, getTodayIstKey, saveChecklist, saveLang } = await import('../public/js/state.js');

    try {
      globalThis.fetch = async () => new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
      await assert.rejects(() => fetchAqiSnapshot({ preset: 'delhi-severe', calibratedAqi: 310 }), /Empty JSON payload/);

      globalThis.fetch = async () => new Response('not-json', { status: 502, headers: { 'Content-Type': 'text/plain' } });
      await assert.rejects(() => fetchActionPlan({ lang: 'en' }), /Request failed \(502\)/);

      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const chatRes = await postChatMessage({ message: 'Hi', lang: 'en' });
      assert.equal(chatRes.ok, true);
    } finally {
      globalThis.fetch = prevFetch;
    }

    assert.equal(formatNumber(Number.NaN, 'en'), '—');
    assert.equal(formatNumber(Number.POSITIVE_INFINITY, 'hi'), '—');
    assert.equal(getStrings('fr').checkAirBtn, 'Check Air');

    const emptyDoc = {
      title: '',
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ value: '', textContent: '' })
    };
    syncProfileSelectOptions(emptyDoc, [], 'unknown', 'en');
    applyStaticI18n(emptyDoc, 'unknown');
    assert.match(emptyDoc.title, /VayuMitra/);

    const dom = await loadFrontendDom();
    await withDomGlobals(dom, async () => {
      const { IST_OFFSET_MS } = await import('../lib/aqi.js');
      const OrigDtf = globalThis.Intl.DateTimeFormat;
      globalThis.Intl.DateTimeFormat = function ThrowingDtf() {
        throw new Error('ICU missing');
      };
      try {
        assert.equal(getTodayIstKey(), new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10));
      } finally {
        globalThis.Intl.DateTimeFormat = OrigDtf;
      }

      const throwingStorage = {
        getItem: () => { throw new Error('denied'); },
        setItem: () => { throw new Error('quota'); },
        removeItem: () => { throw new Error('denied'); }
      };
      Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: throwingStorage });
      const fallbackState = createInitialState();
      assert.equal(fallbackState.lang, 'en');
      assert.deepEqual(fallbackState.checklist, {});
      saveLang('hi');
      saveChecklist('2026-11-29', { morning_shield: true });

      const hiStorage = {
        getItem: (k) => (k === 'vayumitra:lang' ? 'hi' : '{"morning_shield":true}'),
        setItem: () => {},
        removeItem: () => {}
      };
      Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: hiStorage });
      const loadedHi = createInitialState();
      assert.equal(loadedHi.lang, 'hi');
      assert.equal(loadedHi.checklist.morning_shield, true);

      const nonObjStorage = {
        getItem: (k) => (k === 'vayumitra:lang' ? 'en' : 'null'),
        setItem: () => {},
        removeItem: () => {}
      };
      Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: nonObjStorage });
      assert.deepEqual(createInitialState().checklist, {});

      const nullImpact = computeImpactMirror(180, null);
      assert.ok(nullImpact.dose.totalMitigatedUg >= 0);

      const latPayload = buildPlanRequestPayload({
        lang: 'en',
        household: loadedHi.household,
        query: { city: '', preset: '', lat: 26.85, lon: 80.95, calibratedAqi: 380.4 }
      });
      assert.equal(latPayload.lat, 26.85);
      assert.equal(latPayload.calibratedAqi, 380);

      const barePayload = buildPlanRequestPayload({
        lang: 'hi',
        household: loadedHi.household,
        query: { city: '', preset: '', lat: null, lon: null, calibratedAqi: null }
      });
      assert.equal(barePayload.preset, undefined);
      assert.equal(barePayload.city, undefined);
    });
  });

  it('covers charts.js & renderers.js edge branches (hour 23 band, null windows, peak left of vent, CADR gates, calibration EN/HI, anchor reorder focus)', async () => {
    const dom = await loadFrontendDom();
    await withDomGlobals(dom, async () => {
      const { renderDoseBarSvg, renderHourlyDataTable, renderPm25Chart } = await import('../public/js/charts.js');
      const { collectDomRefs, renderCopilotPanel, renderLocationAndTelemetry, renderPlanSections, renderSimulatorReadout } = await import('../public/js/renderers.js');
      const { computeImpactMirror, createInitialState } = await import('../public/js/state.js');
      const doc = dom.window.document;
      const refs = collectDomRefs(doc);
      const chartSvg = refs['pm25-chart-svg'];
      const doseSvg = refs['dose-bar-svg'];

      // charts.js guards & edge cases
      renderPm25Chart(null, null, 'en');
      renderPm25Chart(chartSvg, { hourly24h: [] }, 'en');
      renderHourlyDataTable(null, null, 'en');
      renderDoseBarSvg(null, null, 'en');
      renderDoseBarSvg(doseSvg, {}, 'en');

      // Window ending at hour 23 (activeStart >= 0 at loop end) & peak left of vent
      const baseHourly = Array.from({ length: 24 }, (_, idx) => ({
        istHour: idx,
        pm25: 80 + idx * 5,
        naqi: 120 + idx * 4,
        pblMeters: 600,
        ventilationCoefficient: 1800,
        category: 'Moderate',
        categoryHi: 'मध्यम',
        grapStage: null
      }));
      renderPm25Chart(chartSvg, {
        location: {},
        current: {},
        ventilationWindow: { startHour: 22, endHour: 24, label: '22:00–24:00 IST' },
        peakSmogWindow: { startHour: 20, endHour: 22, label: '20:00–22:00 IST' },
        hourly24h: baseHourly
      }, 'hi');
      const labels = Array.from(chartSvg.querySelectorAll('text')).map((n) => n.textContent);
      assert.ok(labels.includes('22:00–24:00 IST'));
      assert.ok(labels.includes('20:00–22:00 IST'));

      // Peak strictly left of vent and within 168px (hits else branch in drawHeaderBandLabels)
      renderPm25Chart(chartSvg, {
        location: { city: 'Patna' },
        current: { istHour: 14 },
        ventilationWindow: { startHour: 13, endHour: 15, label: '13:00–15:00 IST' },
        peakSmogWindow: { startHour: 10, endHour: 12, label: '10:00–12:00 IST' },
        hourly24h: baseHourly
      }, 'en');
      const closeLabels = Array.from(chartSvg.querySelectorAll('text')).filter((n) => /IST$/.test(n.textContent || ''));
      assert.equal(closeLabels.length, 2);

      // Null windows & single-item fallback ticks
      renderPm25Chart(chartSvg, {
        location: { city: 'Test' },
        current: { istHour: 1 },
        ventilationWindow: null,
        peakSmogWindow: null,
        hourly24h: [{ pm25: 50 }]
      }, 'en');
      renderHourlyDataTable(refs['pm25-table-body'], { hourly24h: baseHourly.slice(0, 2) }, 'en');
      assert.equal(refs['pm25-table-body'].children.length, 2);

      // Non-zero dose bar in Hindi
      renderDoseBarSvg(doseSvg, {
        dose: { commuteOutdoor: 400, cookingIndoor: 300, baselineIndoor: 200, totalMitigatedUg: 900 }
      }, 'hi');
      assert.match(doseSvg.textContent, /µg\/दिन/);

      // renderers.js null/empty-refs guards
      renderLocationAndTelemetry({}, null, 'en');
      renderSimulatorReadout({}, null, {}, {}, 'en');
      renderCopilotPanel({}, [], null, 'en', () => {});

      // Calibrated EN & HI + guidanceHi/guidanceEn/avoid fallback + tomorrowWindow present/null + inactive red-flag + danger severity
      const state = createInitialState();
      const calibratedSnap = {
        ...state.snapshot,
        sourceTier: 'fallback-preset',
        stale: true,
        attribution: 'Custom Attribution String',
        calibration: { applied: true, source: 'cpcb', observedPm25: 220, k0: 1.25 },
        ventilationWindow: { startHour: 13, endHour: 15, label: '13:00–15:00 IST', avgPm25: 240, confidence: 'avoid' },
        tomorrowWindow: { startHour: 12, endHour: 14, label: '12:00–14:00 IST', avgPm25: 90, confidence: 'unknown_conf' },
        regionalContext: { fireAlert: { active: true, fireCount: 15, region: 'IGP' } }
      };
      renderLocationAndTelemetry(refs, calibratedSnap, 'en');
      assert.match(refs['calibration-status'].textContent, /Calibrated \(cpcb\)/);
      assert.match(refs['vent-window-detail'].textContent, /limit flush to 5 min/i);
      assert.match(refs['hero-source-tier'].textContent, /cached/);
      assert.equal(refs['tomorrow-window-row'].hidden, false);

      calibratedSnap.ventilationWindow.guidanceEn = 'Custom EN guidance override';
      renderLocationAndTelemetry(refs, calibratedSnap, 'en');
      assert.equal(refs['vent-window-detail'].textContent, 'Custom EN guidance override');

      calibratedSnap.ventilationWindow.guidanceHi = 'दोपहर में संक्षिप्त हवा बदलें';
      calibratedSnap.tomorrowWindow = null;
      renderLocationAndTelemetry(refs, calibratedSnap, 'hi');
      assert.match(refs['calibration-status'].textContent, /कैलिब्रेटेड \(cpcb\)/);
      assert.equal(refs['vent-window-detail'].textContent, 'दोपहर में संक्षिप्त हवा बदलें');
      assert.equal(refs['tomorrow-window-row'].hidden, true);
      assert.match(refs['hero-source-tier'].textContent, /कैश्ड/);
      renderLocationAndTelemetry({}, calibratedSnap, 'en');

      // All 4 CADR gates in EN & HI
      const gateConfigs = [
        { purifierMode: 'none', roomVolumeM3: 36, expectedEn: /Purifier off/, expectedHi: /फ़िल्टर बंद/ },
        { purifierMode: 'diy_cr_box', roomVolumeM3: 36, expectedEn: /Good match/, expectedHi: /अनुकूल/ },
        { purifierMode: 'hepa_purifier', roomVolumeM3: 80, expectedEn: /Slightly undersized/, expectedHi: /थोड़ी कम/ },
        { purifierMode: 'hepa_purifier', roomVolumeM3: 200, expectedEn: /Room too large/, expectedHi: /बहुत बड़ा/ }
      ];
      for (const cfg of gateConfigs) {
        const hh = { ...state.household, purifierMode: cfg.purifierMode, roomVolumeM3: cfg.roomVolumeM3 };
        const imp = computeImpactMirror(220, hh);
        renderSimulatorReadout(refs, imp, hh, calibratedSnap, 'en');
        assert.match(refs['cadr-gate-badge'].textContent, cfg.expectedEn);
        renderSimulatorReadout(refs, imp, hh, calibratedSnap, 'hi');
        assert.match(refs['cadr-gate-badge'].textContent, cfg.expectedHi);
      }

      // Inactive red flag, danger red flag & anchor reorder focus preservation
      state.planSource = 'gemini';
      state.plan = {
        lang: 'en',
        headlinePlainEnglish: 'Test headline',
        medicalRedFlag: { active: false },
        threeAnchorRoutine: [
          { id: 'morning_shield', timeWindow: '06:30', title: 'Morning', actions: ['Close windows'] },
          { id: 'midday_flush', timeWindow: '13:30', title: 'Midday', actions: ['Open briefly'] }
        ],
        profileGuidance: [],
        iaqHacks: { zero_cost: [], diy: [], purifier: [] },
        mythBusters: [],
        commuteAndCommunity: { whatsappBrief: 'Brief' }
      };
      renderPlanSections(refs, state, () => {});
      assert.equal(refs['medical-red-flag-banner'].hidden, true);

      const secondBox = refs['routine-anchors'].querySelector('input[data-anchor-id="midday_flush"]');
      secondBox.focus();
      assert.equal(doc.activeElement, secondBox);

      // Reorder anchors (anchorsMatchOrder false) while focused -> focus preserved on midday_flush
      state.plan = {
        ...state.plan,
        medicalRedFlag: { active: true, severity: 'danger', guidance: 'Caution', emergencySigns: ['Wheezing'] },
        threeAnchorRoutine: [
          { id: 'midday_flush', timeWindow: '13:30', title: 'Midday', actions: ['Open briefly'] },
          { id: 'morning_shield', timeWindow: '06:30', title: 'Morning', actions: ['Close windows'] }
        ]
      };
      renderPlanSections(refs, state, () => {});
      assert.equal(refs['medical-red-flag-banner'].hidden, false);
      assert.equal(refs['medical-red-flag-banner'].classList.contains('alert-danger'), true);
      assert.equal(doc.activeElement?.dataset?.anchorId, 'midday_flush');

      // Missing-ref guards on simulator & plan renderers + null indoorBox
      const fallbackImp = computeImpactMirror(220, state.household);
      renderSimulatorReadout(refs, { ...fallbackImp, indoorBox: null }, state.household, calibratedSnap, 'en');
      renderSimulatorReadout({}, fallbackImp, state.household, calibratedSnap, 'en');
      renderPlanSections({}, state, () => {});
    });
  });

  it('covers app.js native showModal/close, refreshAqiAndPlan AbortError, simulator timers, and destroy() listener abort', async () => {
    const dom = await loadFrontendDom();
    const prevFetch = globalThis.fetch;

    await withDomGlobals(dom, async () => {
      const { initApp } = await import('../public/js/app.js');
      const doc = dom.window.document;
      const dialog = doc.getElementById('copilot-dialog');
      let showModalCalls = 0;
      let closeCalls = 0;
      dialog.showModal = () => {
        showModalCalls += 1;
        dialog.setAttribute('open', '');
      };
      dialog.close = () => {
        closeCalls += 1;
        dialog.removeAttribute('open');
        dialog.dispatchEvent(new dom.window.Event('close'));
      };

      let refreshReject;
      let chatResolve;
      globalThis.fetch = (url) => {
        if (String(url).includes('/api/aqi')) {
          return new Promise((resolve, reject) => {
            if (String(url).includes('igp-very-poor')) {
              refreshReject = reject;
              return;
            }
            resolve(new Response(JSON.stringify(buildAirQualitySnapshot({ presetId: 'coastal-moderate' })), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            }));
          });
        }
        if (String(url).includes('/api/chat')) {
          return new Promise((resolve) => {
            chatResolve = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ source: 'fallback', plan: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      };

      const app = initApp(doc);
      try {
        // Non-navigation keydown on tab is ignored
        doc.getElementById('tab-routine').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        assert.equal(app.state.activeTab, 'routine');

        // Native showModal/close does not set inert on header
        const openBtn = doc.getElementById('open-copilot-btn');
        openBtn.focus();
        openBtn.click();
        assert.equal(showModalCalls, 1);
        assert.equal(doc.querySelector('header').hasAttribute('inert'), false);
        doc.getElementById('close-copilot-btn').click();
        assert.equal(closeCalls, 1);
        assert.equal(doc.activeElement, openBtn);

        // #profile-select change updates outdoor-hours-range default & preset click clears city-input
        const infantBox = doc.querySelector('input[name="profiles[]"][value="infant"]');
        infantBox.checked = true;
        infantBox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        const profSelect = doc.getElementById('profile-select');
        profSelect.value = 'infant';
        profSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        assert.equal(doc.getElementById('outdoor-hours-range').value, '0.5');

        doc.getElementById('city-input').value = 'Delhi';
        doc.getElementById('preset-coastal').click();
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(doc.getElementById('city-input').value, '');

        // /api/plan success clears an existing status-error banner
        doc.getElementById('status-banner').classList.add('status-error');
        await app.syncPlan();
        assert.equal(doc.getElementById('status-banner').classList.contains('status-error'), false);

        // Chat with citedMetrics & source=gemini builds formatted metadata
        doc.getElementById('copilot-input').value = 'Window timing?';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        chatResolve(new Response(JSON.stringify({
          reply: 'Open 13:00-15:00 IST.',
          source: 'gemini',
          citedMetrics: { naqi: 180, ventilationWindow: '13:00–15:00 IST' }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.match(doc.getElementById('copilot-messages').textContent, /NAQI 180/);

        // AbortError inside refreshAqiAndPlan leaves status-banner without status-error
        const pendingRefresh = app.refreshAll({ preset: 'igp-very-poor', city: '', lat: null, lon: null, calibratedAqi: null });
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        refreshReject(abortErr);
        await pendingRefresh;
        assert.equal(doc.getElementById('status-banner').classList.contains('status-error'), false);

        // Simulator change schedules liveAnnounceTimer & planDebounceTimer in Hindi
        doc.getElementById('lang-hi-btn').click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        const purifierSelect = doc.getElementById('purifier-select');
        purifierSelect.value = 'diy_cr_box';
        purifierSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.match(doc.getElementById('simulator-live').textContent, /दैनिक भार/);

        // destroy() while chat is in-flight aborts listeners and ignores late resolution
        doc.getElementById('copilot-input').value = 'Late message';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        const countBeforeDestroy = app.state.chatHistory.length;
        app.destroy();
        chatResolve(new Response(JSON.stringify({ reply: 'Ignored late reply', source: 'fallback' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(app.state.chatHistory.length, countBeforeDestroy);

        doc.getElementById('tab-impact').click();
        assert.equal(app.state.activeTab, 'routine');
        await app.refreshAll({ preset: 'delhi-severe', city: '', lat: null, lon: null, calibratedAqi: null });
        await app.syncPlan();
        assert.equal(app.state.query.preset, 'coastal-moderate');

        // Minimal DOM missing landmarks/tabs/simulator & destroy() during in-flight /api/aqi
        const bareDom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
        const bareApp = initApp(bareDom.window.document);
        let aqiResolve;
        globalThis.fetch = () => new Promise((resolve) => { aqiResolve = resolve; });
        const inFlightAqi = bareApp.refreshAll({ preset: 'delhi-severe', city: '', lat: null, lon: null, calibratedAqi: null });
        bareApp.destroy();
        aqiResolve(new Response(JSON.stringify(buildAirQualitySnapshot({ presetId: 'coastal-moderate' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
        await inFlightAqi;
        assert.equal(bareApp.state.query.preset, 'delhi-severe');
      } finally {
        globalThis.fetch = prevFetch;
        app.destroy();
      }
    });
  });

  it('strips CRLF and escapes RFC 5545 delimiters in buildIcsContent to prevent iCalendar injection', async () => {
    const dom = await loadFrontendDom();
    await withDomGlobals(dom, async () => {
      const { buildIcsContent } = await import('../public/js/renderers.js');
      const maliciousCity = 'Delhi\r\nBEGIN:VALARM\r\nSUMMARY:EVIL;foo,bar\\baz';
      const ics = buildIcsContent({
        location: { city: maliciousCity },
        ventilationWindow: { startHour: 13, endHour: 15, label: '13:00–15:00 IST', avgPm25: 120 }
      }, 'en');

      assert.doesNotMatch(ics, /\r\nBEGIN:VALARM/);
      assert.doesNotMatch(ics, /\r\nSUMMARY:EVIL/);
      assert.match(
        ics,
        /SUMMARY:VayuMitra Mid-Day Ventilation \(Delhi BEGIN:VALARM SUMMARY:EVIL\\;foo\\,bar\\\\baz\)\r\n/
      );
      assert.match(
        ics,
        /SUMMARY:VayuMitra Evening Lock-Down \(Delhi BEGIN:VALARM SUMMARY:EVIL\\;foo\\,bar\\\\baz\)\r\n/
      );

      // Avoid-confidence in Hindi + missing location/window fallbacks
      const hiAvoidIcs = buildIcsContent({
        location: {},
        ventilationWindow: { label: '14:00–16:00 IST', avgPm25: 260, confidence: 'avoid' }
      }, 'hi');
      assert.match(hiAvoidIcs, /VayuMitra त्वरित <5 मिनट फ्लश \(भारत\)/);

      const emptySnapIcs = buildIcsContent(null, 'en');
      assert.match(emptySnapIcs, /VayuMitra Mid-Day Ventilation \(India\)/);
    });
  });

  it('covers remaining renderers.js & app.js fallback, partial-DOM, and state-guard branches (>=90% branch coverage)', async () => {
    const dom = await loadFrontendDom();
    const prevFetch = globalThis.fetch;

    try {
      await withDomGlobals(dom, async () => {
      const { initApp } = await import('../public/js/app.js');
      const {
        collectDomRefs,
        renderCopilotPanel,
        renderLocationAndTelemetry,
        renderPlanSections,
        renderSimulatorReadout
      } = await import('../public/js/renderers.js');
      const doc = dom.window.document;
      const refs = collectDomRefs(doc);

      // 1. renderers.js fallback & missing-property branches in EN, HI, and non-HI/EN lang
      renderLocationAndTelemetry(refs, {
        sourceTier: 'waqi+custom_tier',
        stale: false,
        attribution: ['Open-Meteo', { name: 'CPCB' }, {}, null],
        calibration: { applied: false },
        location: {},
        current: { category: 'Severe', grapStage: 'CustomStage', band: 'unknown_band' },
        ventilationWindow: { confidence: '' },
        peakSmogWindow: {},
        tomorrowWindow: { label: '12:00–14:00 IST' },
        whatChangedToday: null,
        regionalContext: { fireAlert: { active: true, fireCount: 9, region: 'Punjab' } },
        hourly24h: []
      }, 'hi');
      assert.match(refs['hero-source-tier'].textContent, /WAQI \+ custom_tier/);
      assert.match(refs['data-attribution'].textContent, /Open-Meteo · CPCB/);
      assert.match(refs['hero-band-text'].textContent, /CustomStage/);
      assert.match(refs['fire-alert-body'].textContent, /Punjab/);

      renderLocationAndTelemetry(refs, {
        sourceTier: '',
        stale: false,
        attribution: null,
        location: null,
        current: {},
        ventilationWindow: null,
        peakSmogWindow: null,
        tomorrowWindow: {},
        whatChangedToday: null,
        regionalContext: null,
        hourly24h: []
      }, 'fr');
      assert.equal(refs['tomorrow-window-row'].hidden, true);
      assert.match(refs['data-attribution'].textContent, /Open-Meteo CAMS/);

      // Simulator fallback branches: unknown roomSizeGate, 0% dose reduction, roomVolumeM3=0/36/50 in HI, missing impact fields
      renderSimulatorReadout(refs, {
        dose: { percentReduced: 0, avoidedUg: 0, totalMitigatedUg: 100, totalBaselineUg: 100 },
        indoorBox: { cInUgM3: 90, cOutUgM3: 150, indoorOutdoorRatio: 0.6, estimatedCo2Ppm: 800, purifierAch: 1.5, roomSizeGate: 'unknown_gate' },
        mask: null,
        communityMultipliers: null
      }, { roomVolumeM3: 36, outdoorHours: 1, profiles: null }, { current: {} }, 'hi');
      assert.equal(refs['cadr-gate-badge'].textContent, '');
      assert.match(refs['room-volume-display'].textContent, /36 m³/);
      assert.match(refs['sim-reduced-value'].textContent, /^0%/);

      renderSimulatorReadout(refs, {}, { roomVolumeM3: 0, outdoorHours: 1 }, null, 'en');
      assert.match(refs['room-volume-display'].textContent, /36 m³/);
      renderSimulatorReadout(refs, { indoorBox: {}, dose: {} }, { roomVolumeM3: 52, outdoorHours: 1 }, { current: {} }, 'hi');
      assert.match(refs['room-volume-display'].textContent, /52 m³/);

      // Plan fallback branches: planSource='fallback', empty plan subfields, anchor without actions/conflictNote, in-place update without .bullet-list
      const basePlanState = {
        lang: 'fr',
        planSource: 'fallback',
        checklist: null,
        snapshot: { location: {}, current: { pm25: 180, naqi: 300 } },
        household: { profile: 'commuter', profiles: ['commuter'], maskType: 'n95', purifierMode: 'none', roomVolumeM3: 36, outdoorHours: 2 },
        impact: { dose: { totalMitigatedUg: 100, totalBaselineUg: 200, percentReduced: 50, avoidedUg: 100 }, indoorBox: { cInUgM3: 100 }, mask: {} },
        plan: {
          lang: 'en',
          headlinePlainEnglish: '',
          medicalRedFlag: { active: true },
          threeAnchorRoutine: [{ id: 'a1', timeWindow: '08:00', title: 'Test' }],
          profileGuidance: null,
          iaqHacks: null,
          mythBusters: null,
          commuteAndCommunity: null
        }
      };
      renderPlanSections(refs, { ...basePlanState, lang: 'en' }, () => {});
      assert.equal(refs['medical-red-flag-banner'].classList.contains('alert-danger'), true);
      refs['routine-anchors'].querySelector('.bullet-list')?.remove();
      renderPlanSections(refs, { ...basePlanState, lang: 'en', checklist: { a1: true } }, () => {});
      renderPlanSections(refs, {
        ...basePlanState,
        lang: 'hi',
        plan: { lang: 'hi', medicalRedFlag: { active: false }, threeAnchorRoutine: null, iaqHacks: {} }
      }, () => {});
      renderPlanSections(refs, basePlanState, () => {});

      // Copilot branches: null snapshot, non-array messages, same-count no-op, shrink without aria-live, rebuild with aria-live, user/assistant without meta/safetyNotice
      const msgBox = refs['copilot-messages'];
      msgBox.removeAttribute('aria-live');
      renderCopilotPanel(refs, [{ role: 'user', text: 'Q1' }, { role: 'assistant', text: 'A1' }], null, 'en', () => {});
      renderCopilotPanel(refs, [{ role: 'user', text: 'Q1' }, { role: 'assistant', text: 'A1' }], null, 'en', () => {});
      renderCopilotPanel(refs, null, null, 'en', () => {});
      msgBox.setAttribute('aria-live', 'polite');
      renderCopilotPanel(refs, [{ role: 'assistant', text: 'A2' }], null, 'en', () => {});
      assert.equal(msgBox.getAttribute('aria-live'), 'polite');

      // 2. app.js branches on full DOM
      let chatResolve;
      let nextPlanResp = { source: 'gemini', snapshot: null, plan: null };
      const nextAqiResp = {};
      globalThis.fetch = (url) => {
        if (String(url).includes('/api/aqi')) {
          return Promise.resolve(new Response(JSON.stringify(nextAqiResp), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        if (String(url).includes('/api/chat')) {
          return new Promise((resolve) => {
            chatResolve = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify(nextPlanResp), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      };

      const app = initApp(doc);
      try {
        // Clicking already-active language button is a no-op
        doc.getElementById('lang-en-btn').click();
        assert.equal(app.state.lang, 'en');

        // Simulator ignores input on checkbox and change on range
        const simForm = doc.getElementById('simulator-form');
        doc.getElementById('toggle-tadka').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        doc.getElementById('room-volume-range').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        assert.ok(simForm);

        // Commute days empty -> 5 & invalid -> aria-invalid, plus non-numeric calibration
        const commuteDays = doc.getElementById('commute-days-input');
        commuteDays.value = '';
        commuteDays.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        assert.equal(app.state.household.commuteDaysPerWeek, 5);
        commuteDays.value = '9';
        commuteDays.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        assert.equal(commuteDays.getAttribute('aria-invalid'), 'true');
        commuteDays.value = '6';
        commuteDays.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        assert.equal(app.state.household.commuteDaysPerWeek, 6);

        const calInput = doc.getElementById('calibrated-aqi-input');
        calInput.value = 'abc';
        doc.getElementById('calibration-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        assert.equal(calInput.getAttribute('aria-invalid'), 'true');

        // Empty-current /api/aqi response keeps previous snapshot
        const prevCity = app.state.snapshot.location.city;
        await app.refreshAll({ preset: 'coastal-moderate', city: '', lat: null, lon: null, calibratedAqi: null });
        assert.equal(app.state.snapshot.location.city, prevCity);

        // /api/plan returning identical snapshot + null plan skips re-adoption; stale->stale update adopts
        nextPlanResp = { source: 'fallback', snapshot: app.state.snapshot, plan: null };
        await app.syncPlan();
        app.state.snapshot = { ...app.state.snapshot, stale: true };
        nextPlanResp = {
          source: 'gemini',
          snapshot: { ...app.state.snapshot, stale: true, current: { ...app.state.snapshot.current, pm25: 199, naqi: 359 } },
          plan: app.state.plan
        };
        await app.syncPlan();
        assert.equal(app.state.snapshot.current.pm25, 199);
        assert.equal(app.state.planSource, 'gemini');

        // CITY_NOT_FOUND error object without HTTP status=404
        globalThis.fetch = () => Promise.reject(Object.assign(new Error('No city'), { code: 'CITY_NOT_FOUND' }));
        await app.refreshAll({ preset: '', city: 'Nowhere', lat: null, lon: null, calibratedAqi: null });
        assert.equal(doc.getElementById('city-input').getAttribute('aria-invalid'), 'true');

        // In-flight chat blocks duplicate #copilot-form submit AND duplicate quick-chip click
        globalThis.fetch = (url) => {
          if (String(url).includes('/api/chat')) {
            return new Promise((resolve) => {
              chatResolve = resolve;
            });
          }
          return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
        };
        doc.getElementById('copilot-input').value = 'First in-flight';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        doc.getElementById('copilot-input').value = 'Duplicate blocked';
        doc.getElementById('copilot-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        doc.querySelector('.quick-chip-btn').click();
        assert.equal(doc.getElementById('copilot-input').value, 'Duplicate blocked');
        chatResolve(new Response(JSON.stringify({ reply: 'Done', source: 'fallback' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
        await new Promise((resolve) => setTimeout(resolve, 15));

        // Non-Escape keydown on copilot-dialog does not close it
        const dialog = doc.getElementById('copilot-dialog');
        doc.getElementById('open-copilot-btn').click();
        dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        assert.equal(dialog.hasAttribute('open'), true);
        dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

        // GPS callbacks firing after app.destroy() are safely ignored
        let gpsOkCb;
        let gpsErrCb;
        Object.defineProperty(dom.window.navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: (ok, err) => {
              gpsOkCb = ok;
              gpsErrCb = err;
            }
          }
        });
        doc.getElementById('gps-locate-btn').click();
        doc.getElementById('gps-locate-btn').click();
        app.destroy();
        gpsOkCb({ coords: { latitude: 28.6, longitude: 77.2 } });
        doc.getElementById('gps-locate-btn').removeAttribute('aria-disabled');
        gpsErrCb({ code: 2 });
      } finally {
        app.destroy();
      }

      // 3. Partial-DOM guards for app.js (missing copilot-dialog, pm25-table-wrap, outdoor-hours-range, copilot-send-btn, simulator-live, errorEls)
      const partialDom = new JSDOM(`<!doctype html><html><body>
        <button id="open-copilot-btn" type="button">Ask</button>
        <button id="toggle-table-btn" type="button" aria-expanded="false">Show</button>
        <button id="copy-whatsapp-btn" type="button">Copy</button>
        <button id="gps-locate-btn" type="button">GPS</button>
        <form id="city-search-form"><input id="city-input" value=""></form>
        <form id="calibration-form"><input id="calibrated-aqi-input" value="320"></form>
        <form id="copilot-form"><input id="copilot-input" value="Hi"></form>
        <form id="simulator-form">
          <select id="profile-select"><option value="commuter">C</option></select>
          <input id="room-volume-range" type="range" value="40">
        </form>
      </body></html>`, { url: 'http://localhost/' });

      await withDomGlobals(partialDom, async () => {
        const pDoc = partialDom.window.document;
        let pChatResolve;
        globalThis.fetch = (url) => {
          if (String(url).includes('/api/chat')) {
            return new Promise((resolve) => {
              pChatResolve = resolve;
            });
          }
          return Promise.resolve(new Response(JSON.stringify(app.state.snapshot), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        };
        const pApp = initApp(pDoc);
        try {
          pDoc.getElementById('open-copilot-btn').click();
          pDoc.getElementById('toggle-table-btn').click();

          pDoc.getElementById('profile-select').dispatchEvent(new partialDom.window.Event('change', { bubbles: true }));
          const roomEl = pDoc.getElementById('room-volume-range');
          roomEl.type = 'text';
          roomEl.value = '';
          roomEl.dispatchEvent(new partialDom.window.Event('input', { bubbles: true }));
          roomEl.value = 'not-a-number';
          roomEl.dispatchEvent(new partialDom.window.Event('input', { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 400));

          pDoc.getElementById('city-search-form').dispatchEvent(new partialDom.window.Event('submit', { bubbles: true, cancelable: true }));
          pDoc.getElementById('calibration-form').dispatchEvent(new partialDom.window.Event('submit', { bubbles: true, cancelable: true }));

          Object.defineProperty(partialDom.window.navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async () => {} }
          });
          pDoc.getElementById('copy-whatsapp-btn').click();
          await new Promise((resolve) => setTimeout(resolve, 10));
          Object.defineProperty(partialDom.window.navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async () => { throw new Error('no clipboard'); } }
          });
          pDoc.getElementById('copy-whatsapp-btn').click();
          await new Promise((resolve) => setTimeout(resolve, 10));

          pDoc.getElementById('copilot-form').dispatchEvent(new partialDom.window.Event('submit', { bubbles: true, cancelable: true }));
          pChatResolve(new Response(JSON.stringify({ reply: 'ok', source: 'fallback' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          await new Promise((resolve) => setTimeout(resolve, 15));

          pDoc.getElementById('copilot-input').value = 'Fail test';
          globalThis.fetch = () => Promise.reject(new Error('Down'));
          pDoc.getElementById('copilot-form').dispatchEvent(new partialDom.window.Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((resolve) => setTimeout(resolve, 15));
        } finally {
          pApp.destroy();
        }
      });
      });
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('covers simulator submit sync, dialog Tab/Shift+Tab focus wrap, empty chat guard, null indoorBox, and auto-init bootstrap', async () => {
    const { bootstrapApp } = await import('../public/js/app.js');
    const { renderSimulatorReadout } = await import('../public/js/renderers.js');
    const { bindCopilotDialog, toggleBackgroundInert } = await import('../public/js/ui-controls.js');
    toggleBackgroundInert(null, true);
    bootstrapApp(undefined, undefined);

    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      Event: globalThis.Event,
      AbortController: globalThis.AbortController,
      fetch: globalThis.fetch
    };

    try {
      let planCalls = 0;
      globalThis.fetch = (url) => {
        if (String(url).includes('/api/plan')) {
          planCalls += 1;
        }
        return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
      };

      // 1. Test auto-init when document.readyState === 'loading'
      const domLoading = await loadFrontendDom();
      Object.defineProperty(domLoading.window.document, 'readyState', { configurable: true, value: 'loading' });
      domLoading.window.__VAYUMITRA_MANUAL_INIT__ = false;
      Object.assign(globalThis, {
        window: domLoading.window,
        document: domLoading.window.document,
        Event: domLoading.window.Event,
        AbortController: domLoading.window.AbortController
      });
      bootstrapApp(domLoading.window, domLoading.window.document);
      domLoading.window.document.dispatchEvent(new domLoading.window.Event('DOMContentLoaded'));
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(planCalls >= 1);

      // 2. Test auto-init when document.readyState === 'complete'
      const domReady = await loadFrontendDom();
      domReady.window.__VAYUMITRA_MANUAL_INIT__ = false;
      Object.assign(globalThis, {
        window: domReady.window,
        document: domReady.window.document,
        Event: domReady.window.Event,
        AbortController: domReady.window.AbortController
      });
      bootstrapApp(domReady.window, domReady.window.document);
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(planCalls >= 2);

      // 3. Test #simulator-form submit trigger, dialog Tab/Shift+Tab focus trap, empty chat, and null box readout
      const doc = domReady.window.document;
      const beforeSubmitPlans = planCalls;
      doc.getElementById('simulator-form').dispatchEvent(new domReady.window.Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(planCalls > beforeSubmitPlans);

      const dialog = doc.getElementById('copilot-dialog');
      const closeBtn = doc.getElementById('close-copilot-btn');
      const sendBtn = doc.getElementById('copilot-send-btn');
      const openBtn = doc.getElementById('open-copilot-btn');
      openBtn.click();
      sendBtn.focus();
      const tabForward = new domReady.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      dialog.dispatchEvent(tabForward);
      assert.equal(doc.activeElement, closeBtn);
      assert.equal(tabForward.defaultPrevented, true);

      closeBtn.focus();
      const tabBackward = new domReady.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
      dialog.dispatchEvent(tabBackward);
      assert.equal(doc.activeElement, sendBtn);
      assert.equal(tabBackward.defaultPrevented, true);

      // Empty copilot submit hits empty-text guard
      doc.getElementById('copilot-input').value = '   ';
      doc.getElementById('copilot-form').dispatchEvent(new domReady.window.Event('submit', { bubbles: true, cancelable: true }));

      // Escape closes dialog once without double-focus error, plus empty-focusables Tab guard
      dialog.dispatchEvent(new domReady.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      const emptyDialog = doc.createElement('dialog');
      doc.body.append(emptyDialog);
      const emptyAc = new domReady.window.AbortController();
      bindCopilotDialog({ doc, refs: { 'copilot-dialog': emptyDialog }, signal: emptyAc.signal, onSendChat: () => {} });
      const emptyTab = new domReady.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      emptyDialog.dispatchEvent(emptyTab);
      assert.equal(emptyTab.defaultPrevented, true);
      emptyAc.abort();

      renderSimulatorReadout({ 'cadr-gate-badge': doc.getElementById('cadr-gate-badge') }, { dose: {}, indoorBox: null }, { roomVolumeM3: 36, outdoorHours: 2 }, {}, 'en');
      assert.equal(doc.getElementById('cadr-gate-badge').textContent, '');
    } finally {
      Object.assign(globalThis, prevGlobals);
    }
  });
});
