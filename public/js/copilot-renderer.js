/**
 * @fileoverview DOM renderer for the grounded Ask VayuMitra copilot panel (safe textContent bubbles only).
 */

import { formatNumber, getStrings } from './i18n.js';
import { el, setText } from './dom-helpers.js';

/**
 * Build a single user or assistant chat bubble element safely via textContent.
 * @param {Record<string, any>} msg
 * @returns {HTMLElement}
 */
function buildChatBubble(msg) {
  const isUser = msg.role === 'user';
  const bubble = el('div', isUser ? 'chat-msg chat-msg-user' : 'chat-msg chat-msg-assistant');
  bubble.append(el('p', 'alert-body', String(msg.text || '')));
  if (!isUser && msg.safetyNotice) {
    bubble.append(el('p', 'chat-safety-notice', String(msg.safetyNotice)));
  }
  if (!isUser && msg.meta) {
    bubble.append(el('p', 'chat-meta', String(msg.meta)));
  }
  return bubble;
}

/**
 * Render localized quick-ask prompt buttons when language changes.
 * @param {HTMLElement | null} container
 * @param {readonly string[] | undefined} quickChips
 * @param {'en' | 'hi'} lang
 * @param {(question: string) => void} onQuickChip
 * @param {AbortSignal | null} [signal]
 */
function renderQuickChips(container, quickChips, lang, onQuickChip, signal = null) {
  if (!container || container.dataset.lang === lang) {
    return;
  }
  container.dataset.lang = lang;
  const chips = (quickChips || []).map((q) => {
    const btn = /** @type {HTMLButtonElement} */ (el('button', 'quick-chip-btn', q));
    btn.type = 'button';
    btn.addEventListener('click', () => onQuickChip(q), signal ? { signal } : undefined);
    return btn;
  });
  container.replaceChildren(...chips);
}

/**
 * Incrementally append newly added copilot messages or rebuild on language change.
 * @param {HTMLElement | null} msgBox
 * @param {readonly Record<string, any>[]} messages
 * @param {'en' | 'hi'} lang
 */
function syncCopilotMessages(msgBox, messages, lang) {
  if (!msgBox) {
    return;
  }
  const list = Array.isArray(messages) ? messages : [];
  const prevCount = Number(msgBox.dataset.renderedCount || '0');
  const prevLang = msgBox.dataset.renderedLang || '';
  const needsRebuild = prevLang !== lang || list.length < prevCount || msgBox.children.length !== prevCount;

  if (needsRebuild) {
    const prevLive = msgBox.getAttribute('aria-live');
    msgBox.removeAttribute('aria-live');
    msgBox.replaceChildren(...list.map(buildChatBubble));
    if (prevLive) {
      msgBox.setAttribute('aria-live', prevLive);
    }
  } else if (list.length > prevCount) {
    msgBox.append(...list.slice(prevCount).map(buildChatBubble));
  }
  msgBox.dataset.renderedCount = String(list.length);
  msgBox.dataset.renderedLang = lang;
  if (needsRebuild || list.length > prevCount) {
    msgBox.scrollTop = msgBox.scrollHeight;
  }
}

/**
 * Render quick-ask chips and incrementally append newly added chat bubbles (rebuilding only on clear or language switch).
 * @param {Record<string, any>} refs
 * @param {readonly Record<string, any>[]} messages
 * @param {Record<string, any>} snapshot
 * @param {'en' | 'hi'} lang
 * @param {(question: string) => void} onQuickChip
 * @param {AbortSignal | null} [signal]
 */
export function renderCopilotPanel(refs, messages, snapshot, lang, onQuickChip, signal = null) {
  const dict = getStrings(lang);
  const city = String(snapshot?.location?.city || '');
  const naqi = snapshot?.current?.naqi;
  const naqiText = Number.isFinite(Number(naqi)) ? formatNumber(Number(naqi), lang) : '—';
  const win = String(snapshot?.ventilationWindow?.label || '');
  setText(refs['copilot-grounded-meta'], `${city} · NAQI ${naqiText} · ${win}`);

  renderQuickChips(refs['copilot-quick-chips'], dict.quickChips, lang, onQuickChip, signal);
  syncCopilotMessages(refs['copilot-messages'], messages, lang);
}
