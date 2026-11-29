import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as libAqi from '../lib/aqi.js';
import * as pubAqi from '../public/lib/aqi.js';
import * as libImpact from '../lib/impact.js';
import * as pubImpact from '../public/lib/impact.js';
import * as libRec from '../lib/recommender.js';
import * as pubRec from '../public/lib/recommender.js';
import * as libVal from '../lib/validation.js';
import * as pubVal from '../public/lib/validation.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB_DIR = path.join(ROOT_DIR, 'lib');
const PUBLIC_LIB_DIR = path.join(ROOT_DIR, 'public', 'lib');

describe('lib/ <-> public/lib/ isomorphic mirror parity', () => {
  it('keeps every module in lib/ 100% byte-identical in public/lib/', async () => {
    const libFiles = (await fs.readdir(LIB_DIR)).filter((name) => name.endsWith('.js')).sort();
    const publicLibFiles = (await fs.readdir(PUBLIC_LIB_DIR)).filter((name) => name.endsWith('.js')).sort();

    assert.deepEqual(libFiles, ['aqi.js', 'impact.js', 'recommender.js', 'validation.js']);
    assert.deepEqual(publicLibFiles, libFiles);

    for (const file of libFiles) {
      const [srcBuf, destBuf] = await Promise.all([
        fs.readFile(path.join(LIB_DIR, file)),
        fs.readFile(path.join(PUBLIC_LIB_DIR, file))
      ]);
      assert.equal(
        Buffer.compare(srcBuf, destBuf),
        0,
        `public/lib/${file} is out of sync with lib/${file}; run npm run sync:lib`
      );
    }
  });

  it('executes public/lib/aqi.js helpers, inversions, calibration, windows, and snapshots in parity with lib/aqi.js', () => {
    assert.equal(pubAqi.clamp(20, 0, 10), 10);
    assert.equal(pubAqi.normalizeHour24(NaN), 0);
    assert.equal(pubAqi.normalizeHour24(-1), 23);
    assert.equal(pubAqi.normalizeHour24(24), 0);

    assert.equal(pubAqi.computeNaqi(null).naqi, 0);
    assert.equal(pubAqi.computeNaqi({ carbon_monoxide: 800 }).subIndices.co, 40);
    assert.equal(pubAqi.computeNaqi({ co: 1000, coUnit: 'ug/m3' }).subIndices.co, 50);
    assert.equal(pubAqi.computeNaqi({ co: 1.0 }).subIndices.co, 50);
    assert.equal(pubAqi.computeNaqi({ pm25: 1500 }).naqi, 999);
    assert.equal(pubAqi.classifyNaqi(NaN).naqi, 0);
    assert.equal(pubAqi.classifyNaqi(460).grapStage, 'Stage IV (Severe+)');

    assert.equal(pubAqi.cpcbPm25SubIndexToUgM3(0), 0);
    assert.equal(pubAqi.cpcbPm25SubIndexToUgM3(999), 1028.7);
    assert.equal(pubAqi.usEpaPm25AqiToUgM3(-5), 0);
    assert.equal(pubAqi.usEpaPm25AqiToUgM3(149), 55);
    assert.equal(pubAqi.usEpaPm25AqiToUgM3(600), 650.4);

    const steadySnap = pubAqi.buildAirQualitySnapshot({ presetId: 'coastal-moderate' });
    const steadyYesterday = pubAqi.buildAirQualitySnapshot({
      presetId: 'coastal-moderate',
      yesterday: { peakPm25: steadySnap.current.pm25 }
    });
    assert.ok(['better', 'steady', 'worse'].includes(steadyYesterday.whatChangedToday.trend));

    assert.equal(pubAqi.computeInversionRisk(null, null).ventilationCoefficient, null);
    assert.equal(pubAqi.computeInversionRisk(350, 2).inversionRisk, 'High');
    assert.equal(pubAqi.computeInversionRisk(650, 2.5).inversionRisk, 'Moderate');
    assert.equal(pubAqi.computeInversionRisk(1300, 3.5).inversionRisk, 'Low');

    assert.deepEqual(pubAqi.applyPblCalibration([], 100), []);
    assert.deepEqual(pubAqi.applyPblCalibration([{ time: '2026-11-25T10:00', pm2_5: 50 }], null)[0].pm25, 50);
    const zeroCal = pubAqi.applyPblCalibration([{ time: '2026-11-25T07:00', pm25: 0, pblMeters: 200 }], 180, 0);
    assert.equal(zeroCal[0].pm25, 180);

    assert.equal(pubAqi.findVentilationWindow([]).label, '13:00–15:00 IST');
    assert.equal(pubAqi.findVentilationWindow([{ istHour: 11, pm25: 70 }]).isDaytime, false);
    assert.equal(
      pubAqi.findVentilationWindow([
        { time: '2026-11-25T12:00', pm25: 250 },
        { time: '2026-11-25T13:00', pm25: 250 }
      ]).confidence,
      'avoid'
    );
    const gapped = pubAqi.findVentilationWindow([
      { time: 123, pm25: 80 },
      { time: 'bad-time', pm25: 80 },
      { time: '2026-11-25T08:00:00+00:00', pm25: 80, pblMeters: 500, windSpeed10mMs: 1.5 },
      { time: '2026-11-25T14:00+05:30', pm25: 80, pblMeters: 1200, windSpeed10mMs: 3.0 },
      { istHour: 15, pm25: 80, pblMeters: 1200, windSpeed10mMs: 3.0 }
    ]);
    assert.equal(gapped.startHour, 14);

    assert.match(pubAqi.formatVentilationGuidance({ confidence: 'safe' }, 'en'), /20–30 min/);
    assert.match(pubAqi.formatVentilationGuidance({ confidence: 'avoid' }, 'hi'), /5 मिनट/);
    assert.match(pubAqi.formatVentilationGuidance(null, 'en'), /15–20 min/);

    const pubSnap = pubAqi.buildAirQualitySnapshot({ presetId: 'delhi-severe', currentHourIst: 8, calibratedAqi: 420 });
    const libSnap = libAqi.buildAirQualitySnapshot({ presetId: 'delhi-severe', currentHourIst: 8, calibratedAqi: 420 });
    assert.deepEqual(pubSnap, libSnap);
    assert.equal(pubAqi.buildAirQualitySnapshot(null).location.presetId, 'delhi-severe');
    assert.equal(pubAqi.buildAirQualitySnapshot({ presetId: 'coastal-moderate', currentHourIst: 14 }).whatChangedToday.trend, 'better');
    assert.equal(pubAqi.buildAirQualitySnapshot({ presetId: 'igp-very-poor', currentHourIst: 14 }).whatChangedToday.trend, 'steady');
    assert.equal(pubAqi.buildAirQualitySnapshot({ presetId: 'coastal-moderate', yesterday: { peakPm25: 300 } }).whatChangedToday.trend, 'better');
    assert.equal(pubAqi.buildAirQualitySnapshot({ presetId: 'delhi-severe', yesterday: { peakPm25: 50, naqi: 80 } }).whatChangedToday.trend, 'worse');
    assert.equal(pubAqi.buildAirQualitySnapshot({ presetId: 'coastal-moderate', waqiUsEpaPm25Aqi: 149 }).calibration.observedPm25, 55);
    assert.equal(pubAqi.buildAirQualitySnapshot({ presetId: 'coastal-moderate', observedPm25: 95 }).calibration.observedPm25, 95);

    const series48h = Array.from({ length: 48 }, (_, i) => ({
      time: `2026-11-${i < 24 ? '25' : '26'}T${String(i % 24).padStart(2, '0')}:00`,
      pm25: i % 24 >= 12 && i % 24 <= 14 ? 70 : 210
    }));
    const snap48 = pubAqi.buildAirQualitySnapshot({ hourly48h: series48h });
    assert.ok(snap48.tomorrowWindow);
    const snapOver24 = pubAqi.buildAirQualitySnapshot({ hourly24h: series48h });
    assert.ok(snapOver24.tomorrowWindow);
  });

  it('executes public/lib/impact.js dosimetry, CADR gates, and commute/community math in parity with lib/impact.js', () => {
    const opts = {
      outdoorPm25: 220,
      profile: 'infant',
      maskType: 'n95',
      purifierMode: 'diy_cr_box',
      roomVolumeM3: 36,
      noExhaustTadka: true,
      indoorIncenseOrCoil: true,
      dryJhaduSweeping: true,
      sealed24hNoFlush: true,
      commuteFrom: 'diesel_cab',
      commuteTo: 'metro_bus',
      dailyKm: 20,
      communityActions: ['compost_leaves', 'watchman_thermal_gear']
    };
    assert.deepEqual(pubImpact.calculateHouseholdImpact(opts), libImpact.calculateHouseholdImpact(opts));

    assert.equal(pubImpact.calculateHouseholdImpact({ purifierMode: 'hepa_purifier', roomVolumeM3: 100 }).indoorBox.roomSizeGate, 'undersized');
    assert.equal(pubImpact.calculateHouseholdImpact({ purifierMode: 'hepa_purifier', roomVolumeM3: 200 }).indoorBox.roomSizeGate, 'oversized_room');
    assert.equal(pubImpact.calculateHouseholdImpact({ commuteFrom: 'petrol_car', commuteTo: 'petrol_car' }).commute.co2eSavedKgPerWeek, 0);
    assert.equal(pubImpact.calculateHouseholdImpact({ commuteFrom: 'wfh', commuteTo: 'metro_bus' }).commute.isBeneficialSwap, false);
    assert.equal(pubImpact.calculateHouseholdImpact({ commuteFrom: 'petrol_car', commuteTo: 'anti_idling' }).commute.isBeneficialSwap, true);
    assert.equal(pubImpact.calculateHouseholdImpact({ outdoorPm25: 0, noExhaustTadka: false, dryJhaduSweeping: false }).indoorBox.indoorOutdoorRatio, 1);
    assert.equal(pubImpact.calculateHouseholdImpact(null).profile, 'commuter');
    assert.equal(pubImpact.calculateHouseholdImpact({ profile: { toString: null }, maskType: { toString: null } }).mask.effective, 'none');
  });

  it('executes public/lib/recommender.js bilingual plans, red flags, and chat fallbacks in parity with lib/recommender.js', () => {
    const planArgs = {
      presetId: 'delhi-severe',
      profiles: ['infant', 'school_child', 'elderly_cardiac', 'asthmatic', 'commuter', 'outdoor_worker'],
      lang: 'hi',
      communityActions: ['compost_leaves']
    };
    const pubPlan = pubRec.generateDeterministicPlan(planArgs);
    const libPlan = libRec.generateDeterministicPlan(planArgs);
    assert.equal(pubPlan.headlinePlainEnglish, libPlan.headlinePlainEnglish);
    assert.deepEqual(pubPlan.medicalRedFlag, libPlan.medicalRedFlag);

    assert.equal(pubRec.generateDeterministicPlan().lang, 'en');
    assert.equal(pubRec.generateDeterministicPlan(null).lang, 'en');
    assert.equal(pubRec.generateDeterministicPlan({ presetId: 'coastal-moderate', profiles: ['commuter'] }).medicalRedFlag.severity, 'none');
    assert.equal(pubRec.generateDeterministicPlan({ presetId: 'coastal-moderate', profiles: ['asthmatic'] }).medicalRedFlag.severity, 'elevated');

    const cleanSnap = pubAqi.buildAirQualitySnapshot({ presetId: 'coastal-moderate', currentHourIst: 14 });
    assert.match(pubRec.buildWhatsappBrief(cleanSnap, { communityMultipliers: [] }, false), /0 g PM2\.5\/wk/);
    assert.match(pubRec.buildWhatsappBrief(cleanSnap, {}, true), /0 kg CO2e/);
    assert.match(pubRec.buildHeadline(cleanSnap, {}, false), /0%/);
    assert.equal(pubRec.buildThreeAnchorRoutine({ ventilationWindow: { confidence: 'avoid' } }, ['commuter'], false)[1].status, 'avoid');
    assert.equal(pubRec.buildThreeAnchorRoutine({ current: { inversionRisk: 'High' } }, ['commuter'], false)[0].status, 'shield');
    assert.equal(pubRec.buildThreeAnchorRoutine({}, ['infant'], true)[0].status, 'caution');
    assert.equal(pubRec.buildMedicalRedFlag(80, ['commuter'], false).severity, 'none');
    assert.equal(pubRec.buildMedicalRedFlag(350, ['commuter'], false).severity, 'elevated');
    assert.equal(pubRec.buildMedicalRedFlag(450, ['asthmatic'], false).severity, 'critical');
    assert.equal(pubRec.buildMedicalRedFlag(80, ['commuter'], true).severity, 'none');
    assert.equal(pubRec.buildMedicalRedFlag(350, ['commuter'], true).severity, 'elevated');
    assert.equal(pubRec.buildMedicalRedFlag(450, ['asthmatic'], true).severity, 'critical');

    const messages = [
      'Can infant wear N95 mask?',
      'Can school child wear mask?',
      'When to open window for exercise?',
      'Is DIY Corsi-Rosenthal HEPA purifier good?',
      'Does tadka cooking coil smoke hurt?',
      'Asthma cardiac inhaler advice?',
      'How much commute RWA savings?',
      'Today summary'
    ];
    for (const msg of messages) {
      assert.deepEqual(
        pubRec.generateFallbackChatReply({ message: msg, presetId: 'delhi-severe', lang: 'en' }),
        libRec.generateFallbackChatReply({ message: msg, presetId: 'delhi-severe', lang: 'en' })
      );
      assert.deepEqual(
        pubRec.generateFallbackChatReply({ message: msg, presetId: 'delhi-severe', lang: 'hi' }),
        libRec.generateFallbackChatReply({ message: msg, presetId: 'delhi-severe', lang: 'hi' })
      );
    }
    assert.equal(pubRec.generateFallbackChatReply().source, 'fallback');
    const customImpactReply = pubRec.generateFallbackChatReply({
      message: 'How much commute savings?',
      snapshot: {
        ...cleanSnap,
        current: { ...cleanSnap.current, inversionRisk: 'Unknown' },
        ventilationWindow: { ...cleanSnap.ventilationWindow, confidence: 'unknown' }
      },
      impact: { dose: { avoidedUg: 0 }, indoorBox: { cInUgM3: 30 }, co2eSavedKgPerWeek: 0, pm25AvoidedGPerWeek: 0, communityMultipliers: [] },
      lang: 'en'
    });
    assert.match(customImpactReply.reply, /500 homes = 0 g PM2\.5\/wk/);
    assert.equal(
      pubRec.generateFallbackChatReply({
        message: 'When to open windows?',
        snapshot: { ...cleanSnap, current: { ...cleanSnap.current, inversionRisk: 'Unknown' }, ventilationWindow: { ...cleanSnap.ventilationWindow, confidence: 'unknown' } },
        impact: { dose: { avoidedUg: 0 }, indoorBox: { cInUgM3: 30 }, co2eSavedKgPerWeek: 0, pm25AvoidedGPerWeek: 0 },
        lang: 'hi'
      }).source,
      'fallback'
    );
  });

  it('executes public/lib/validation.js guards, bounds, and sanitization in parity with lib/validation.js', () => {
    assert.equal(pubVal.hasForbiddenKeys(JSON.parse('{"__proto__":{"x":1}}')), true);
    assert.equal(pubVal.hasForbiddenKeys(Object.create({ a: 1 })), true);
    assert.equal(pubVal.sanitizePlainText('A\u0085\u202E<tag>B\r\n'), 'AtagB');
    assert.equal(pubVal.sanitizePlainText('A\u0085B\u202E<tag>\rC'), 'ABtag C');
    assert.equal(pubVal.sanitizePlainText(123), '');

    const queries = [
      undefined,
      { lat: '28.6', lon: '77.2', calibratedAqi: '300' },
      { lat: '28.6' },
      { lon: '77.2' },
      { lang: 'fr' },
      { preset: 'bad' },
      { calibratedAqi: '   ' },
      { calibratedAqi: 300.5 },
      { city: ' '.repeat(161) },
      { city: '<<<>>>' }
    ];
    for (const q of queries) {
      assert.deepEqual(pubVal.validateAqiQuery(q), libVal.validateAqiQuery(q));
    }

    const plans = [
      null,
      { profiles: [], communityActions: ['compost_leaves'], noExhaustTadka: true },
      { profiles: 'commuter' },
      { communityActions: ['bad'] },
      { commuteDaysPerWeek: 3.5 },
      { noExhaustTadka: 'yes' },
      { city: 123 }
    ];
    for (const p of plans) {
      assert.deepEqual(pubVal.validatePlanRequest(p), libVal.validatePlanRequest(p));
    }

    const chats = [
      null,
      { message: 'Hi <user>', history: [{ role: 'model', content: 'Hello' }], context: { profile: 'commuter' } },
      { message: ' '.repeat(1001) },
      { message: 'hi', history: 'bad' },
      { message: 'hi', history: [{ role: 'user', text: '<<<>>>' }] },
      { message: 'hi', context: { maskType: 'bad' } },
      { message: 'hi', history: [null, { role: 'user' }, { role: 'invalid', text: 'abc' }, 'str'] }
    ];
    for (const c of chats) {
      assert.deepEqual(pubVal.validateChatRequest(c), libVal.validateChatRequest(c));
    }

    let deep = { ok: true };
    for (let i = 0; i < 25; i += 1) {
      deep = { nested: deep };
    }
    const tamperedProto = Object.setPrototypeOf({ city: 'Delhi' }, { extra: 1 });
    assert.equal(pubVal.hasForbiddenKeys(deep), libVal.hasForbiddenKeys(deep));
    assert.equal(pubVal.hasForbiddenKeys(tamperedProto), true);
    assert.deepEqual(pubVal.validateAqiQuery(undefined), libVal.validateAqiQuery(undefined));
    assert.deepEqual(pubVal.validateAqiQuery(123), libVal.validateAqiQuery(123));
    assert.deepEqual(pubVal.validateAqiQuery({ lang: 'fr' }), libVal.validateAqiQuery({ lang: 'fr' }));
    assert.deepEqual(pubVal.validateAqiQuery({ lat: 99, lon: 77 }), libVal.validateAqiQuery({ lat: 99, lon: 77 }));
    assert.deepEqual(pubVal.validateAqiQuery({ lat: 28, lon: 'bad' }), libVal.validateAqiQuery({ lat: 28, lon: 'bad' }));
    assert.deepEqual(pubVal.validateAqiQuery({ calibratedAqi: {} }), libVal.validateAqiQuery({ calibratedAqi: {} }));
    assert.deepEqual(pubVal.validateAqiQuery({ calibratedAqi: 1000 }), libVal.validateAqiQuery({ calibratedAqi: 1000 }));
    assert.deepEqual(pubVal.validateAqiQuery({ city: 'Lucknow', preset: 'igp-very-poor' }), libVal.validateAqiQuery({ city: 'Lucknow', preset: 'igp-very-poor' }));
    assert.deepEqual(pubVal.validateAqiQuery({ city: 42 }), libVal.validateAqiQuery({ city: 42 }));
    assert.deepEqual(pubVal.validatePlanRequest({ profile: 'alien' }), libVal.validatePlanRequest({ profile: 'alien' }));
    assert.deepEqual(pubVal.validatePlanRequest({ roomVolumeM3: 'huge' }), libVal.validatePlanRequest({ roomVolumeM3: 'huge' }));
    assert.deepEqual(pubVal.validateChatRequest(123), libVal.validateChatRequest(123));
    assert.deepEqual(pubVal.validateChatRequest({ message: 42 }), libVal.validateChatRequest({ message: 42 }));
    assert.deepEqual(
      pubVal.validateChatRequest({ message: 'hi', history: [{ role: 'user', text: 'hello' }] }),
      libVal.validateChatRequest({ message: 'hi', history: [{ role: 'user', text: 'hello' }] })
    );
  });
});
