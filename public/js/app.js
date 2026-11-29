/**
 * @fileoverview VayuMitra frontend orchestration: 0ms deterministic boot + async /api/plan sync,
 * section-scoped rendering, AbortController API/DOM lifecycle, bilingual i18n, and chat orchestration.
 */

import { applyStaticI18n, formatNumber, getStrings, syncProfileSelectOptions } from './i18n.js';
import {
  buildPlanRequestPayload,
  computeImpactMirror,
  createInitialState,
  getTodayIstKey,
  saveChecklist,
  saveLang
} from './state.js';
import { fetchActionPlan, fetchAqiSnapshot, isAbortError, postChatMessage } from './api.js';
import {
  collectDomRefs,
  generateDeterministicPlan,
  renderCopilotPanel,
  renderLocationAndTelemetry,
  renderPlanSections,
  renderSimulatorReadout
} from './renderers.js';
import {
  bindCopilotDialog,
  bindSimulatorEvents,
  bindTabs,
  bindUtilityActions,
  clearFieldInvalid,
  readHouseholdFromDom,
  setButtonAriaDisabled,
  setFieldInvalid,
  syncPressedButtons,
  syncProfileOutdoorHours,
  toggleBackgroundInert,
  updateSelectedCheckboxStyles
} from './ui-controls.js';
import { bindLocationHandlers } from './location-handlers.js';

/**
 * Update copilot loading indicators using `aria-disabled` to preserve keyboard focus.
 * @param {Record<string, any>} refs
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
 * Clear transient copy, copilot, and status notices after a language switch.
 * @param {Record<string, any>} refs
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
 * @param {Record<string, any>} dict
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
      const msg = err instanceof Error ? err.message : String(err);
      state.plan = buildDeterministicPlanForState(state);
      state.planSource = 'error-fallback';
      setStatus(`${dict.planFallbackError}${msg}`, true);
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
  if (err?.status === 404 || err?.code === 'CITY_NOT_FOUND') {
    setFieldInvalid(refs['city-input'], 'city-error', refs['city-error'], String(dict.cityNotFoundError));
    setStatus(String(dict.cityNotFoundError), true);
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  setStatus(`${dict.errorPrefix}${msg}`, true);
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
  const historySlice = state.chatHistory
    .slice(-6)
    .map(/** @param {{ role: string, text: string }} m */ (m) => ({ role: m.role, text: m.text }));
  const pendingList = [...state.chatHistory, { role: 'user', text: trimmed }];
  ctx.chatInFlight = true;
  setCopilotLoading(refs, true, state.lang, doc);
  renderCopilotPanel(refs, pendingList, state.snapshot, state.lang, ctx.onSendChat, ctx.signal);

  try {
    const data = await postChatMessage({
      message: trimmed,
      history: historySlice,
      lang: state.lang,
      context: buildPlanRequestPayload(state)
    });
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
      const msg = err instanceof Error ? err.message : String(err);
      refs['copilot-status'].textContent = `${getStrings(state.lang).copilotErrorPrefix}${msg}`;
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
 * Handle instant 0ms simulator recalculation and debounced or immediate server plan sync.
 * @param {Record<string, any>} ctx
 * @param {Event} event
 * @param {boolean} [immediate]
 */
function handleSimulatorChange(ctx, event, immediate = false) {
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
  if (immediate) {
    syncServerPlan(ctx);
    return;
  }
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
  /** @type {Record<string, any>} */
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
    setStatus: /** @param {string} msg @param {boolean} [isError] */ (msg, isError = false) => {
      const banner = refs['status-banner'];
      if (!banner) {
        return;
      }
      banner.textContent = msg;
      banner.classList.toggle('status-error', Boolean(isError && msg));
    },
    toggleChecklist: /** @param {string} anchorId @param {boolean} checked */ (anchorId, checked) => {
      state.checklist[anchorId] = checked;
      saveChecklist(getTodayIstKey(), state.checklist);
    },
    onSendChat: /** @param {string} text */ (text) => sendChatPrompt(ctx, text),
    refreshAqiAndPlan: /** @param {Record<string, unknown>} [pendingQuery] @param {(() => void) | null} [onSuccess] */
      (pendingQuery, onSuccess = null) => refreshAqiAndPlan(ctx, pendingQuery, onSuccess)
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
  bindSimulatorEvents(doc, signal, (event, immediate) => handleSimulatorChange(ctx, event, immediate));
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
 * @returns {{ state: Record<string, any>, refreshAll: (pendingQuery?: Record<string, unknown>, onSuccess?: (() => void) | null) => Promise<void>, syncPlan: () => Promise<void>, destroy: () => void }}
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

/**
 * Auto-start VayuMitra when running in a browser unless manual initialization is requested.
 * @param {Record<string, any> | undefined} [win]
 * @param {Document | undefined} [doc]
 */
export function bootstrapApp(win = typeof window !== 'undefined' ? window : undefined, doc = typeof document !== 'undefined' ? document : undefined) {
  if (!win || !doc || win.__VAYUMITRA_MANUAL_INIT__) {
    return;
  }
  const start = () => {
    const app = initApp(doc);
    app.syncPlan();
  };
  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
}

bootstrapApp();
