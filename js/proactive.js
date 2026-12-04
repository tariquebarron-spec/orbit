// proactive.js — the companion speaking first.
//
// This is the difference between an assistant you have to remember to open and
// one that feels alive. A static web app can't run code while closed, so the
// rituals fire when you open it and when it's due — plus a local notification
// scheduled while the tab is alive. Reliable background push needs a push
// service and a server; the hooks are marked below if you add one later.

import * as db from './store.js';
import { speakFirst, writeTodaysJournal } from './brain.js';
import { consolidate, generateInsights } from './memory.js';
import { overduePeople, dashboard } from './tools.js';

const RITUALS = {
  morning: { from: 5,  to: 11, key: 'ritual:morning' },
  evening: { from: 19, to: 24, key: 'ritual:evening' },
};

function dueToday(key) {
  return db.getSetting(key, '').then((last) => last !== db.todayKey());
}

async function markDone(key) {
  return db.setSetting(key, db.todayKey());
}

/**
 * Decide whether the companion has something to say unprompted right now.
 * Returns { kind, text } or null. Called on app open and every 20 minutes
 * while open.
 */
export async function checkRituals() {
  const hour = new Date().getHours();

  for (const [kind, win] of Object.entries(RITUALS)) {
    if (hour < win.from || hour >= win.to) continue;
    if (!(await dueToday(win.key))) continue;
    const enabled = await db.getSetting(`enable:${kind}`, true);
    if (!enabled) continue;
    await markDone(win.key);
    const text = await speakFirst(kind);
    return { kind, text };
  }

  // Between rituals: a nudge, but at most one per day and only if there is
  // actually something to nudge about.
  if (await dueToday('ritual:nudge')) {
    const worth = await nudgeWorthwhile();
    if (worth) {
      await markDone('ritual:nudge');
      const text = await speakFirst('nudge');
      return { kind: 'nudge', text };
    }
  }

  return null;
}

async function nudgeWorthwhile() {
  const overdue = await overduePeople();
  if (overdue.some((p) => p.over > 3)) return true;
  const dash = await dashboard();
  if (dash.overdueTasks > 0) return true;
  if (dash.habits.some((h) => h.streak >= 3 && !h.doneToday)) return true;
  return false;
}

/** Nightly-ish housekeeping, run on open when due. */
export async function housekeeping() {
  const out = {};
  // Yesterday's journal, if it never got written.
  const y = new Date(); y.setDate(y.getDate() - 1);
  const yKey = db.todayKey(y);
  const hasYesterday = (await db.byIndex('journal', 'day', yKey)).length;
  const lastJournal = await db.getSetting('lastJournalAttempt', '');
  if (!hasYesterday && lastJournal !== yKey) {
    await db.setSetting('lastJournalAttempt', yKey);
    try { out.journal = await writeTodaysJournal(); } catch {}
  }

  // Memory consolidation.
  try { out.consolidation = await consolidate(); } catch {}

  // Insights, weekly.
  const lastInsight = await db.getSetting('lastInsights', 0);
  if (Date.now() - lastInsight > 6 * 86400000) {
    await db.setSetting('lastInsights', Date.now());
    try { out.insights = await generateInsights(); } catch {}
  }

  return out;
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export async function askNotificationPermission() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  return Notification.requestPermission();
}

export function notify(title, body, tag = 'orbit') {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    // Through the service worker when available, so it works when the tab is
    // backgrounded on Android/desktop.
    if (navigator.serviceWorker?.ready) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification(title, { body, tag, icon: './icons/icon-192.png', badge: './icons/icon-192.png' });
      }).catch(() => new Notification(title, { body, tag }));
    } else {
      new Notification(title, { body, tag });
    }
  } catch { /* ignore */ }
}

/**
 * While the app is open, hold a timer for the next ritual window so a
 * notification fires even if the user switches apps. On iOS this only
 * survives while the PWA is in memory.
 *
 * To make this fully reliable: add a serverless cron + Web Push
 * (pushManager.subscribe) and send from the server. Hook: replace this
 * function's body with a subscribe call and keep the rest of the app as-is.
 */
export function scheduleLocalReminders() {
  const now = new Date();
  const targets = [];
  for (const [kind, win] of Object.entries(RITUALS)) {
    const t = new Date(now);
    t.setHours(win.from + 2, 0, 0, 0);
    if (t > now) targets.push({ kind, at: t });
  }
  for (const { kind, at } of targets) {
    const ms = at - now;
    if (ms > 0 && ms < 12 * 3600000) {
      setTimeout(async () => {
        const win = RITUALS[kind];
        if (!(await dueToday(win.key))) return;
        const enabled = await db.getSetting(`enable:${kind}`, true);
        if (!enabled) return;
        const p = await db.getSetting('persona', {});
        notify(
          p?.name || 'Orbit',
          kind === 'morning' ? 'I was thinking about your day.' : 'How did today actually go?',
          `ritual-${kind}`
        );
      }, ms);
    }
  }
}

/** Overdue-contact nudge surfaced as a card, not a notification. */
export async function pendingCards() {
  const cards = [];
  const overdue = await overduePeople();
  for (const p of overdue.slice(0, 3)) {
    cards.push({
      type: 'person',
      personId: p.id,
      title: `Reach out to ${p.name}`,
      body: p.daysSince === null
        ? `You added ${p.name} but have never logged contact.`
        : `${p.daysSince} days since you last connected — your ${p.tier} cadence is ${p.cadence}.`,
      hint: p.matters ? `They care about: ${p.matters}` : '',
    });
  }
  const dash = await dashboard();
  for (const h of dash.habits) {
    if (h.streak >= 3 && !h.doneToday) {
      cards.push({
        type: 'habit',
        title: `${h.name} — ${h.streak} day streak`,
        body: h.why ? `Your reason: "${h.why}"` : 'Not logged yet today.',
      });
    }
  }
  return cards;
}
