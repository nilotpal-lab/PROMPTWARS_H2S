/**
 * @fileoverview DOM renderers for the daily action plan, medical red-flag alert,
 * routine anchor checklist, IAQ hacks, myth-busters, WhatsApp brief, and fridge print sheet.
 */

import { generateDeterministicPlan } from '../lib/recommender.js';
import { getStrings } from './i18n.js';
import { el, setText } from './dom-helpers.js';

/**
 * Update an existing anchor card in place without recreating its focused checkbox node.
 * @param {Element} card
 * @param {Record<string, any>} item
 * @param {boolean} checked
 * @param {Record<string, any>} dict
 */
function updateAnchorCardInPlace(card, item, checked, dict) {
  const checkbox = /** @type {HTMLInputElement | null} */ (card.querySelector('input[type="checkbox"]'));
  if (checkbox) {
    checkbox.checked = checked;
  }
  setText(card.querySelector('.anchor-title-text'), `${item.title} (${dict.anchorDoneLabel})`);
  setText(card.querySelector('.status-pill'), item.timeWindow);
  setText(card.querySelector('.anchor-conflict-note'), item.conflictNote || '');
  const ul = card.querySelector('.bullet-list');
  if (ul) {
    const items = Array.isArray(item.actions) ? item.actions : [];
    ul.replaceChildren(...items.map(/** @param {string} act */ (act) => el('li', null, act)));
  }
}

/**
 * Build a routine anchor card element with an accessible completion checkbox.
 * @param {Record<string, any>} item
 * @param {boolean} checked
 * @param {Record<string, any>} dict
 * @param {(anchorId: string, checked: boolean) => void} onToggleCheck
 * @param {AbortSignal | null} [signal]
 * @returns {HTMLElement}
 */
function buildAnchorCard(item, checked, dict, onToggleCheck, signal = null) {
  const card = el('article', 'anchor-card');
  card.dataset.anchorId = String(item.id || '');
  const head = el('div', 'anchor-header');
  const checkLabel = el('label', 'anchor-check-label');
  const checkbox = /** @type {HTMLInputElement} */ (el('input'));
  checkbox.type = 'checkbox';
  checkbox.dataset.anchorId = String(item.id || '');
  checkbox.checked = checked;
  checkbox.addEventListener('change', () => onToggleCheck(String(item.id || ''), checkbox.checked), signal ? { signal } : undefined);
  checkLabel.append(checkbox, el('span', 'anchor-title-text', `${item.title} (${dict.anchorDoneLabel})`));

  head.append(checkLabel, el('span', 'status-pill tabular-nums', item.timeWindow));
  card.append(head, el('p', 'muted-caption anchor-conflict-note', item.conflictNote || ''));

  const ul = el('ul', 'bullet-list');
  for (const act of item.actions || []) {
    ul.append(el('li', null, act));
  }
  card.append(ul);
  return card;
}

/**
 * Check whether rendered anchor cards already match the incoming anchor IDs in order.
 * @param {readonly Element[]} existing
 * @param {readonly Record<string, any>[]} list
 * @returns {boolean}
 */
function anchorsMatchOrder(existing, list) {
  return existing.length === list.length && list.every((item, idx) => {
    const node = /** @type {HTMLElement | undefined} */ (existing[idx]);
    return Boolean(node && node.dataset && node.dataset.anchorId === item.id);
  });
}

/**
 * Read currently focused anchor checkbox ID inside container before rebuild.
 * @param {HTMLElement} container
 * @returns {string | null}
 */
function readFocusedAnchorId(container) {
  const activeEl = /** @type {HTMLElement | null | undefined} */ (container.ownerDocument?.activeElement);
  if (!activeEl || !container.contains(activeEl)) {
    return null;
  }
  return activeEl.dataset?.anchorId || null;
}

/**
 * Render or incrementally update the 3-anchor daily routine list while preserving focus.
 * @param {Record<string, any>} refs
 * @param {readonly Record<string, any>[] | undefined} anchors
 * @param {Record<string, boolean>} checklist
 * @param {'en' | 'hi'} lang
 * @param {(anchorId: string, checked: boolean) => void} onToggleCheck
 * @param {AbortSignal | null} [signal]
 */
function renderAnchors(refs, anchors, checklist, lang, onToggleCheck, signal = null) {
  const container = /** @type {HTMLElement | null} */ (refs['routine-anchors']);
  if (!container) {
    return;
  }
  const dict = getStrings(lang);
  const list = anchors || [];
  const existing = Array.from(container.children);

  if (anchorsMatchOrder(existing, list)) {
    for (const [idx, item] of list.entries()) {
      updateAnchorCardInPlace(existing[idx], item, Boolean(checklist[item.id]), dict);
    }
    return;
  }

  const focusedAnchorId = readFocusedAnchorId(container);
  const cards = list.map((item) => buildAnchorCard(item, Boolean(checklist[item.id]), dict, onToggleCheck, signal));
  container.replaceChildren(...cards);
  if (focusedAnchorId) {
    const target = Array.from(container.querySelectorAll('input')).find(
      (inp) => inp.dataset.anchorId === focusedAnchorId
    );
    target?.focus();
  }
}

/**
 * Render member-specific mask, outdoor timing, and priority action cards.
 * @param {HTMLElement | null} container
 * @param {readonly Record<string, any>[] | undefined} list
 * @param {'en' | 'hi'} lang
 */
function renderProfileGuidance(container, list, lang) {
  if (!container) {
    return;
  }
  const dict = getStrings(lang);
  const cards = (list || []).map((item) => {
    const card = el('article', 'guidance-card');
    card.append(
      el('h4', 'mini-heading', item.label),
      el('p', 'muted-caption', `${dict.maskRuleLabel}: ${item.maskRule}`),
      el('p', 'muted-caption', `${dict.outdoorRuleLabel}: ${item.outdoorRule}`),
      el('p', 'card-detail', `${dict.priorityActionLabel}: ${item.priorityAction}`)
    );
    return card;
  });
  container.replaceChildren(...cards);
}

/**
 * Render budget-tiered indoor air interventions and smog myth-buster cards.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} plan
 * @param {'en' | 'hi'} lang
 */
function renderIaqAndMyths(refs, plan, lang) {
  const dict = getStrings(lang);
  const hacks = plan.iaqHacks || {};
  /** @type {readonly [string, readonly Record<string, any>[]][]} */
  const tiers = [
    [String(dict.tierZeroCost), hacks.zero_cost || []],
    [String(dict.tierDiy), hacks.diy || []],
    [String(dict.tierPurifier), hacks.purifier || []]
  ];
  const iaqBox = /** @type {HTMLElement | null} */ (refs['iaq-hacks-container']);
  if (iaqBox) {
    const tierCards = [];
    for (const [tierLabel, items] of tiers) {
      for (const item of items) {
        const card = el('article', 'iaq-tier-card');
        card.append(el('span', 'tier-badge', tierLabel), el('h4', 'mini-heading', item.title), el('p', 'card-detail', item.detail));
        tierCards.push(card);
      }
    }
    iaqBox.replaceChildren(...tierCards);
  }

  const mythBox = /** @type {HTMLElement | null} */ (refs['myth-busters-list']);
  if (mythBox) {
    const cards = (plan.mythBusters || []).map(/** @param {Record<string, any>} m */ (m) => {
      const card = el('article', 'myth-card');
      card.append(
        el('p', 'meta-label', `${dict.mythClaimLabel}: ${m.myth}`),
        el('p', 'card-detail', `${dict.mythFactLabel}: ${m.reality}`)
      );
      return card;
    });
    mythBox.replaceChildren(...cards);
  }
}

/**
 * Render the medical red-flag alert banner and emergency symptom list when active.
 * @param {Record<string, any>} refs
 * @param {Record<string, any> | null | undefined} flag
 */
function renderMedicalRedFlag(refs, flag) {
  const banner = /** @type {HTMLElement | null} */ (refs['medical-red-flag-banner']);
  if (!banner) {
    return;
  }
  const active = Boolean(flag && flag.active);
  banner.hidden = !active;
  banner.classList.remove('alert-danger', 'alert-critical');
  if (!active || !flag) {
    return;
  }
  banner.classList.add(flag.severity === 'critical' ? 'alert-critical' : 'alert-danger');
  setText(refs['red-flag-guidance'], flag.guidance || '');
  const signsEl = /** @type {HTMLElement | null} */ (refs['red-flag-signs']);
  if (signsEl) {
    const items = (flag.emergencySigns || []).map(/** @param {string} s */ (s) => el('li', null, s));
    signsEl.replaceChildren(...items);
  }
}

/**
 * Populate the print-only Fridge Sheet summary, routine anchors, and safety note.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} snapshot
 * @param {Record<string, any>} plan
 * @param {'en' | 'hi'} lang
 */
function renderPrintSheet(refs, snapshot, plan, lang) {
  const city = snapshot?.location?.city || (lang === 'hi' ? 'भारत' : 'India');
  const title = lang === 'hi' ? `वायुमित्र फ्रिज कार्य शीट — ${city}` : `VayuMitra Fridge Sheet — ${city}`;
  setText(refs['print-sheet-title'], title);
  setText(refs['print-sheet-summary'], plan.headlinePlainEnglish || '');
  const anchorsEl = /** @type {HTMLElement | null} */ (refs['print-sheet-anchors']);
  if (anchorsEl) {
    const items = (plan.threeAnchorRoutine || []).map(/** @param {Record<string, any>} a */ (a) =>
      el('p', null, `${a.timeWindow} · ${a.title}: ${(a.actions || []).join(' ')}`)
    );
    anchorsEl.replaceChildren(...items);
  }
  setText(refs['print-sheet-safety'], plan.medicalRedFlag?.active ? plan.medicalRedFlag.guidance : '');
}

/**
 * Resolve the localized source pill label for the active action plan.
 * @param {Record<string, any>} dict
 * @param {Record<string, any>} state
 * @param {'en' | 'hi'} lang
 * @returns {string}
 */
function resolvePlanBadgeLabel(dict, state, lang) {
  if (state.plan?.lang === lang && state.planSource === 'gemini') {
    return String(dict.sourceGemini);
  }
  if (state.planSource === 'error-fallback') {
    return String(dict.sourcePlanOffline);
  }
  return String(dict.sourceFallback);
}

/**
 * Render the Daily Action Plan section, Medical Red-Flag banner, checklist, myths, WhatsApp brief & print view.
 * @param {Record<string, any>} refs
 * @param {Record<string, any>} state
 * @param {(anchorId: string, checked: boolean) => void} onToggleCheck
 * @param {AbortSignal | null} [signal]
 */
export function renderPlanSections(refs, state, onToggleCheck, signal = null) {
  const lang = state.lang === 'hi' ? 'hi' : 'en';
  const dict = getStrings(lang);
  const plan = state.plan?.lang === lang
    ? state.plan
    : generateDeterministicPlan({
        snapshot: state.snapshot,
        impact: state.impact,
        ...state.household,
        lang
      });

  setText(refs['plan-source-badge'], resolvePlanBadgeLabel(dict, state, lang));
  setText(refs['plan-headline'], plan.headlinePlainEnglish || '');
  renderMedicalRedFlag(refs, plan.medicalRedFlag);

  renderAnchors(refs, plan.threeAnchorRoutine, state.checklist || {}, lang, onToggleCheck, signal);
  renderProfileGuidance(refs['profile-guidance-list'], plan.profileGuidance, lang);
  renderIaqAndMyths(refs, plan, lang);

  const brief = plan.commuteAndCommunity?.whatsappBrief || '';
  setText(refs['whatsapp-brief-text'], brief);
  const fallbackInput = refs['whatsapp-fallback-input'];
  if (fallbackInput && 'value' in fallbackInput) {
    fallbackInput.value = brief;
  }
  renderPrintSheet(refs, state.snapshot, plan, lang);
}
