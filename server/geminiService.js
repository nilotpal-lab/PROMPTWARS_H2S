/**
 * @fileoverview Grounded @google/genai Interactions service with strict model allowlist,
 * static system_instruction, JSON-serialized prompt boundaries, daily/RPM circuit breakers,
 * in-flight coalescing, post-LLM schema & safety floor verification, and deterministic fallback.
 */

import { createHash } from 'node:crypto';
import { SAFETY_LIMITS, generateFallbackChatReply } from '../lib/recommender.js';
import { createRequestCoalescer, createTtlCache } from './cache.js';
import {
  CHAT_RESPONSE_SCHEMA,
  PLAN_RESPONSE_SCHEMA,
  STATIC_CHAT_SYSTEM_INSTRUCTION,
  STATIC_PLAN_SYSTEM_INSTRUCTION,
  checkSafeString,
  clauseViolatesSafety,
  mergeValidatedPlan,
  validateNoticeField
} from './geminiGuardrails.js';
import { redactSecrets } from './httpClient.js';

export { clauseViolatesSafety };

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const MODEL_NAME_REGEX = /^gemini-[a-z0-9.-]+$/;
const GEMINI_TIMEOUT_MS = 6500;
const PLAN_CACHE_TTL_MS = 10 * 60 * 1000;

/** @typedef {{ interactions: { create: (params: Record<string, unknown>, opts: Record<string, unknown>) => Promise<Record<string, unknown>> } }} GenAiClientLike */

/**
 * Compute deterministic SHA-256 hex digest of a JSON-serializable payload.
 * @param {unknown} payload
 * @returns {string}
 */
function sha256Hex(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Validate Gemini model name against strict allowlist regex.
 * @param {unknown} rawModel
 * @returns {string}
 */
function resolveValidModel(rawModel) {
  if (typeof rawModel === 'string' && MODEL_NAME_REGEX.test(rawModel.trim())) {
    return rawModel.trim();
  }
  return DEFAULT_MODEL;
}

/**
 * Parse positive integer env setting safely.
 * @param {unknown} raw
 * @param {number} fallback
 * @returns {number}
 */
function parseCap(raw, fallback) {
  const num = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

/**
 * Extract raw output text from an @google/genai Interaction object.
 * @param {Record<string, unknown> | null | undefined} interaction
 * @returns {string}
 */
function extractInteractionText(interaction) {
  if (!interaction || interaction.status === 'failed' || interaction.status === 'cancelled') {
    return '';
  }
  if (typeof interaction.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  if (Array.isArray(interaction.outputs)) {
    return interaction.outputs
      .filter((item) => Boolean(item) && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string')
      .map((item) => String(item.text))
      .join('')
      .trim();
  }
  return typeof interaction.text === 'string' ? interaction.text.trim() : '';
}

/**
 * Build compact snapshot key fields used for plan coalescing and caching.
 * @param {Record<string, any>} snapshot
 * @returns {Record<string, unknown>}
 */
function buildSnapshotKeyPart(snapshot) {
  const loc = snapshot.location || {};
  const cur = snapshot.current || {};
  return {
    city: loc.city ?? null,
    lat: loc.lat ?? null,
    lon: loc.lon ?? null,
    pm25: cur.pm25 ?? null,
    naqi: cur.naqi ?? null,
    ventilationWindow: snapshot.ventilationWindow ?? null
  };
}

/**
 * Build deterministic SHA-256 coalescing/cache key for plan enhancement requests.
 * @param {Record<string, any>} snapshot
 * @param {Record<string, any>} impact
 * @param {Record<string, any>} validated
 * @returns {string}
 */
function buildPlanCoalesceKey(snapshot, impact, validated) {
  const box = impact.indoorBox || {};
  const optional = {
    roomVolumeM3: validated.roomVolumeM3 ?? box.roomVolumeM3 ?? null,
    outdoorHours: validated.outdoorHours ?? null,
    dailyKm: validated.dailyKm ?? null,
    commuteDaysPerWeek: validated.commuteDaysPerWeek ?? null,
    commuteFrom: validated.commuteFrom ?? null,
    commuteTo: validated.commuteTo ?? null
  };
  const flags = [
    Boolean(validated.noExhaustTadka),
    Boolean(validated.indoorIncenseOrCoil),
    Boolean(validated.dryJhaduSweeping),
    Boolean(validated.sealed24hNoFlush)
  ];
  return sha256Hex({
    kind: 'plan',
    lang: validated.lang,
    profile: validated.profile || impact.profile,
    profiles: validated.profiles,
    maskType: validated.maskType,
    purifierMode: validated.purifierMode,
    optional,
    flags,
    communityActions: validated.communityActions || [],
    snapshot: buildSnapshotKeyPart(snapshot)
  });
}

/**
 * Build serialized JSON prompt input for Gemini plan enhancement.
 * @param {Record<string, any>} snapshot
 * @param {Record<string, any>} impact
 * @param {Record<string, any>} baselinePlan
 * @param {Record<string, any>} validated
 * @returns {Record<string, unknown>}
 */
function buildPlanInputPayload(snapshot, impact, baselinePlan, validated) {
  return {
    lang: validated.lang,
    city: snapshot.location.city,
    current: snapshot.current,
    ventilationWindow: snapshot.ventilationWindow,
    peakSmogWindow: snapshot.peakSmogWindow,
    whatChangedToday: snapshot.whatChangedToday,
    impactSummary: {
      profile: impact.profile,
      dose: impact.dose,
      indoorBox: impact.indoorBox,
      co2eSavedKgPerWeek: impact.co2eSavedKgPerWeek,
      pm25AvoidedGPerWeek: impact.pm25AvoidedGPerWeek,
      communityMultipliers: impact.communityMultipliers
    },
    baselinePlan: {
      headlinePlainEnglish: baselinePlan.headlinePlainEnglish,
      threeAnchorRoutine: baselinePlan.threeAnchorRoutine,
      profileGuidance: baselinePlan.profileGuidance,
      whatsappBrief: baselinePlan.commuteAndCommunity.whatsappBrief
    },
    safetyLimits: SAFETY_LIMITS
  };
}

/**
 * Build serialized JSON prompt input for Gemini chat responses.
 * @param {{
 *   message: string,
 *   history: unknown[],
 *   lang: string,
 *   snapshot: Record<string, any>,
 *   impact: Record<string, any>
 * }} args
 * @returns {Record<string, unknown>}
 */
function buildChatInputPayload({ message, history, lang, snapshot, impact }) {
  return {
    lang,
    message,
    history,
    snapshot: {
      city: snapshot.location.city,
      current: snapshot.current,
      ventilationWindow: snapshot.ventilationWindow,
      peakSmogWindow: snapshot.peakSmogWindow
    },
    impact: {
      profile: impact.profile,
      mask: impact.mask,
      indoorBox: impact.indoorBox,
      dose: impact.dose,
      co2eSavedKgPerWeek: impact.co2eSavedKgPerWeek,
      pm25AvoidedGPerWeek: impact.pm25AvoidedGPerWeek
    },
    safetyLimits: SAFETY_LIMITS
  };
}

/**
 * Build deterministic SHA-256 coalescing key for chat requests.
 * @param {{
 *   message: string,
 *   history: unknown[],
 *   lang: string,
 *   snapshot: Record<string, any>,
 *   impact: Record<string, any>
 * }} args
 * @returns {string}
 */
function buildChatCoalesceKey({ message, history, lang, snapshot, impact }) {
  return sha256Hex({
    kind: 'chat',
    message,
    history,
    lang,
    location: snapshot.location,
    current: snapshot.current,
    ventilationWindow: snapshot.ventilationWindow,
    profile: impact.profile,
    mask: impact.mask,
    cInUgM3: impact.indoorBox?.cInUgM3 ?? null,
    avoidedUg: impact.dose?.avoidedUg ?? null
  });
}

/**
 * Build deterministic fallback chat response when Gemini fails or is rejected by safety guards.
 * @param {{ ok: boolean, reason?: string }} res
 * @param {{
 *   message: string,
 *   history: unknown[],
 *   lang: string,
 *   snapshot: Record<string, any>,
 *   impact: Record<string, any>,
 *   naqi: number,
 *   citedMetrics: Record<string, unknown>
 * }} ctx
 * @returns {Record<string, unknown>}
 */
function buildChatFallback(res, { message, history, lang, snapshot, impact, naqi }) {
  const fallbackReason = res.ok ? 'safety_or_schema_rejected' : res.reason;
  if (fallbackReason !== 'missing_api_key') {
    console.warn('Gemini chat degrading to deterministic fallback:', fallbackReason);
  }
  const fallback = generateFallbackChatReply({ message, history, lang, snapshot, impact });
  const defaultNotice = lang === 'hi' ? 'गंभीर प्रदूषण सतर्कता सक्रिय' : 'High-AQI medical red-flag active';
  return {
    reply: fallback.reply,
    source: 'fallback',
    fallbackReason,
    groundedNaqi: naqi,
    citedMetrics: fallback.citedMetrics,
    ...(naqi > 300 ? { safetyNotice: defaultNotice } : {})
  };
}

/**
 * Verify and format a Gemini chat interaction response, falling back safely on rejection.
 * @param {{ ok: boolean, reason?: string, parsed?: Record<string, unknown> }} res
 * @param {{
 *   message: string,
 *   history: unknown[],
 *   lang: string,
 *   snapshot: Record<string, any>,
 *   impact: Record<string, any>,
 *   naqi: number,
 *   citedMetrics: Record<string, unknown>
 * }} ctx
 * @param {string} apiKey
 * @returns {Record<string, unknown>}
 */
function buildChatResult(res, ctx, apiKey) {
  if (!res.ok) {
    return buildChatFallback(res, ctx);
  }
  const secrets = [apiKey];
  const reply = checkSafeString(res.parsed?.reply, 1200, ctx.naqi, secrets);
  const noticeCheck = validateNoticeField(res.parsed?.safetyNotice, ctx.naqi, secrets);
  if (!reply || !noticeCheck.valid) {
    return buildChatFallback(res, ctx);
  }
  return {
    reply,
    source: 'gemini',
    groundedNaqi: ctx.naqi,
    citedMetrics: ctx.citedMetrics,
    ...(noticeCheck.value ? { safetyNotice: noticeCheck.value } : {})
  };
}

/**
 * Classify an interaction error into timeout or upstream_error after redacting secrets.
 * @param {unknown} err
 * @param {string} apiKey
 * @returns {'timeout' | 'upstream_error'}
 */
function classifyErrorReason(err, apiKey) {
  const msg = redactSecrets(err instanceof Error ? err.message : String(err), [apiKey]);
  const errName = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  if (errName === 'AbortError' || errName === 'TimeoutError' || /timeout|aborted/i.test(msg)) {
    return 'timeout';
  }
  return 'upstream_error';
}

/**
 * Create daily and RPM circuit-breaker quota tracker.
 * @param {number} dailyCap
 * @param {number} rpmCap
 * @param {() => number} now
 * @returns {() => boolean}
 */
function createQuotaTracker(dailyCap, rpmCap, now) {
  let currentDay = '';
  let dailyCount = 0;
  /** @type {number[]} */
  let minuteStamps = [];

  return () => {
    const t = now();
    const dayKey = new Date(t).toISOString().slice(0, 10);
    if (dayKey !== currentDay) {
      currentDay = dayKey;
      dailyCount = 0;
    }
    minuteStamps = minuteStamps.filter((s) => t - s < 60_000);
    if (dailyCount >= dailyCap || minuteStamps.length >= rpmCap) {
      return false;
    }
    dailyCount += 1;
    minuteStamps.push(t);
    return true;
  };
}

/**
 * Create lazy-loaded @google/genai client accessor.
 * @param {() => string} getApiKey
 * @param {((opts: { apiKey: string }) => GenAiClientLike) | null} customClientFactory
 * @param {() => Promise<typeof import('@google/genai')>} [sdkImporter]
 * @returns {() => Promise<GenAiClientLike | null>}
 */
function createClientLoader(getApiKey, customClientFactory, sdkImporter = () => import('@google/genai')) {
  /** @type {GenAiClientLike | null} */
  let clientInstance = null;

  return async () => {
    const apiKey = getApiKey();
    if (!apiKey) {
      return null;
    }
    if (!clientInstance) {
      if (customClientFactory) {
        clientInstance = customClientFactory({ apiKey });
      } else {
        const { GoogleGenAI } = await sdkImporter();
        clientInstance = /** @type {GenAiClientLike} */ (/** @type {unknown} */ (new GoogleGenAI({ apiKey })));
      }
    }
    return clientInstance;
  };
}

/**
 * Execute a single guarded Gemini Interactions API call and parse its JSON response.
 * @param {{
 *   getClient: () => Promise<GenAiClientLike | null>,
 *   checkAndIncrementQuota: () => boolean,
 *   getApiKey: () => string,
 *   model: string,
 *   systemInstruction: string,
 *   inputPayload: Record<string, unknown>,
 *   schema: Record<string, unknown>
 * }} cfg
 * @returns {Promise<{ ok: boolean, reason?: string, parsed?: Record<string, unknown> }>}
 */
async function invokeGeminiInteraction(cfg) {
  const client = await cfg.getClient();
  if (!client) {
    return { ok: false, reason: 'missing_api_key' };
  }
  if (!cfg.checkAndIncrementQuota()) {
    return { ok: false, reason: 'quota_exceeded' };
  }

  try {
    const interaction = await client.interactions.create(
      {
        model: cfg.model,
        system_instruction: cfg.systemInstruction,
        input: JSON.stringify(cfg.inputPayload),
        store: false,
        response_format: { type: 'text', mime_type: 'application/json', schema: cfg.schema }
      },
      {
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        timeout_ms: GEMINI_TIMEOUT_MS,
        retries: { strategy: 'none' }
      }
    );
    const rawText = extractInteractionText(interaction);
    if (!rawText) {
      return { ok: false, reason: 'invalid_schema' };
    }
    return { ok: true, parsed: /** @type {Record<string, unknown>} */ (JSON.parse(rawText)) };
  } catch (err) {
    const apiKey = cfg.getApiKey();
    const safeMsg = redactSecrets(err instanceof Error ? err.message : String(err), [apiKey]);
    console.warn('Gemini interaction failed; falling back:', safeMsg);
    if (err instanceof SyntaxError) {
      return { ok: false, reason: 'invalid_schema' };
    }
    return { ok: false, reason: classifyErrorReason(err, apiKey) };
  }
}

/**
 * Finalize, validate, and cache a plan enhancement interaction result.
 * @param {{ ok: boolean, reason?: string, parsed?: Record<string, unknown> }} res
 * @param {{
 *   snapshot: Record<string, any>,
 *   impact: Record<string, any>,
 *   baselinePlan: Record<string, any>,
 *   generatedAt: string,
 *   apiKey: string,
 *   planCache: ReturnType<typeof createTtlCache>,
 *   cacheKey: string
 * }} ctx
 * @returns {Record<string, unknown>}
 */
function finalizePlanResult(res, { snapshot, impact, baselinePlan, generatedAt, apiKey, planCache, cacheKey }) {
  if (!res.ok) {
    if (res.reason !== 'missing_api_key') {
      console.warn('Gemini plan enhancement degraded to fallback:', res.reason);
    }
    return { source: 'fallback', fallbackReason: res.reason, generatedAt, snapshot, impact, plan: baselinePlan };
  }
  const merged = mergeValidatedPlan(res.parsed, baselinePlan, Number(snapshot.current.naqi), [apiKey]);
  if (!merged) {
    console.warn('Gemini plan rejected by schema or medical safety floor; using fallback');
    return { source: 'fallback', fallbackReason: 'safety_or_schema_rejected', generatedAt, snapshot, impact, plan: baselinePlan };
  }
  const verifiedResult = { source: 'gemini', generatedAt, snapshot, impact, plan: merged };
  planCache.set(cacheKey, verifiedResult, PLAN_CACHE_TTL_MS);
  return verifiedResult;
}

/**
 * Create the Gemini Interactions service with circuit breaker, coalescing, and fallback.
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   clientFactory?: (opts: { apiKey: string }) => GenAiClientLike,
 *   sdkImporter?: () => Promise<typeof import('@google/genai')>,
 *   now?: () => number
 * }} [deps]
 * @returns {{
 *   enhancePlan: (args: { snapshot: Record<string, any>, impact: Record<string, any>, baselinePlan: Record<string, any>, validated: Record<string, any> }) => Promise<Record<string, any>>,
 *   answerChat: (args: { message: string, history: unknown[], lang: string, snapshot: Record<string, any>, impact: Record<string, any> }) => Promise<Record<string, any>>
 * }}
 */
export function createGeminiService(deps = {}) {
  const env = deps.env ?? process.env;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const model = resolveValidModel(env.GEMINI_MODEL);
  const customClientFactory = typeof deps.clientFactory === 'function' ? deps.clientFactory : null;
  const planCache = createTtlCache({ maxEntries: 100, now });
  const coalescer = createRequestCoalescer();
  const getApiKey = () => String(env.GEMINI_API_KEY ?? '').trim();
  const getClient = createClientLoader(getApiKey, customClientFactory, deps.sdkImporter);
  const checkAndIncrementQuota = createQuotaTracker(
    parseCap(env.GEMINI_DAILY_CAP, 400),
    parseCap(env.GEMINI_RPM_CAP, 20),
    now
  );
  /**
   * Invoke a single schema-validated Gemini interaction.
   * @param {string} systemInstruction
   * @param {Record<string, unknown>} inputPayload
   * @param {Record<string, unknown>} schema
   * @returns {Promise<{ ok: boolean, reason?: string, parsed?: Record<string, unknown> }>}
   */
  const invoke = (systemInstruction, inputPayload, schema) =>
    invokeGeminiInteraction({ getClient, checkAndIncrementQuota, getApiKey, model, systemInstruction, inputPayload, schema });

  return {
    enhancePlan: async ({ snapshot, impact, baselinePlan, validated }) => {
      const cacheKey = buildPlanCoalesceKey(snapshot, impact, validated);
      const cached = /** @type {Record<string, any> | undefined} */ (planCache.get(cacheKey));
      if (cached) {
        return { ...cached, snapshot, impact };
      }
      const inputPayload = buildPlanInputPayload(snapshot, impact, baselinePlan, validated);
      const res = await coalescer.run(cacheKey, () => invoke(STATIC_PLAN_SYSTEM_INSTRUCTION, inputPayload, PLAN_RESPONSE_SCHEMA));
      return finalizePlanResult(res, {
        snapshot, impact, baselinePlan, generatedAt: new Date(now()).toISOString(), apiKey: getApiKey(), planCache, cacheKey
      });
    },
    answerChat: async ({ message, history, lang, snapshot, impact }) => {
      const naqi = Number(snapshot.current.naqi);
      const citedMetrics = {
        naqi, pm25: Number(snapshot.current.pm25), ventilationWindow: snapshot.ventilationWindow.label, avoidedUg: Number(impact.dose.avoidedUg)
      };
      const key = buildChatCoalesceKey({ message, history, lang, snapshot, impact });
      const inputPayload = buildChatInputPayload({ message, history, lang, snapshot, impact });
      const res = await coalescer.run(key, () => invoke(STATIC_CHAT_SYSTEM_INSTRUCTION, inputPayload, CHAT_RESPONSE_SCHEMA));
      return buildChatResult(res, { message, history, lang, snapshot, impact, naqi, citedMetrics }, getApiKey());
    }
  };
}
