// memory.js — the part that makes it feel like it knows you.
//
// Three layers, following the structure Tolan describes:
//   1. core      — a small set of pinned facts, always in context
//   2. memories  — everything else, retrieved by relevance per turn
//   3. live tail — the last N raw conversation turns (handled in brain.js)
//
// Memories are extracted by a cheap model after each exchange, scored on
// retrieval, and consolidated on a schedule so the store doesn't rot.

import * as db from './store.js';
import { MEMORY, STOP } from './config.js';
import { callLLM } from './llm.js';

// --- tokenizing for the overlap scorer -------------------------------------

function tokens(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
  );
}

function overlap(aSet, bSet) {
  let n = 0;
  for (const t of aSet) if (bSet.has(t)) n++;
  // Normalize so a long memory isn't automatically the best match.
  return n / Math.sqrt(Math.max(bSet.size, 1));
}

// --- writing ---------------------------------------------------------------

/**
 * Store one memory.
 * kind: fact | preference | emotion | event | relationship | goal | pattern
 * importance: 1-5. 5 means "never let this fall out of context."
 */
export async function remember({ text, kind = 'fact', subject = '', importance = 2, source = 'chat' }) {
  if (!text || !String(text).trim()) return null;
  const row = {
    text: String(text).trim(),
    kind,
    subject: String(subject || '').toLowerCase(),
    importance: Math.max(1, Math.min(5, Number(importance) || 2)),
    source,
    at: new Date().toISOString(),
    touchedAt: new Date().toISOString(),
    uses: 0,
    core: importance >= 5 ? 1 : 0,
  };
  return db.add('memories', row);
}

export async function forget(id) {
  return db.del('memories', id);
}

export async function setCore(id, isCore) {
  const m = await db.get('memories', id);
  if (!m) return;
  m.core = isCore ? 1 : 0;
  if (isCore) m.importance = Math.max(m.importance, 4);
  return db.put('memories', m);
}

// --- retrieval -------------------------------------------------------------

/**
 * Score every memory against the current moment and return the best ones.
 * `query` is usually the last couple of user messages concatenated.
 */
export async function retrieve(query, limit = MEMORY.retrieveCount) {
  const mems = await db.all('memories');
  if (!mems.length) return { core: [], relevant: [] };

  const q = tokens(query);
  const now = Date.now();
  const scored = [];

  for (const m of mems) {
    if (m.core) continue; // core is returned separately and always included
    const mt = tokens(m.text + ' ' + m.subject);
    const ov = overlap(q, mt) * MEMORY.overlapWeight;
    const imp = (m.importance / 5) * MEMORY.importanceWeight;
    const ageDays = (now - new Date(m.at).getTime()) / 86400000;
    const rec = Math.pow(0.5, ageDays / MEMORY.halfLifeDays) * MEMORY.recencyWeight;
    const acc = Math.log1p(m.uses || 0) * MEMORY.accessWeight;
    scored.push({ m, score: ov + imp + rec + acc });
  }

  scored.sort((a, b) => b.score - a.score);
  // Only surface things with at least some topical or importance pull.
  const relevant = scored.filter((s) => s.score > 0.35).slice(0, limit).map((s) => s.m);

  const core = mems
    .filter((m) => m.core)
    .sort((a, b) => b.importance - a.importance)
    .slice(0, MEMORY.coreCount);

  // Mark what we used, so frequently-recalled things get stickier.
  for (const m of [...core, ...relevant]) {
    m.uses = (m.uses || 0) + 1;
    m.touchedAt = new Date().toISOString();
    db.put('memories', m).catch(() => {});
  }

  return { core, relevant };
}

/** Render retrieved memories into the text block that goes in the prompt. */
export function renderMemories({ core, relevant }) {
  const lines = [];
  if (core.length) {
    lines.push('WHAT YOU ALWAYS KNOW ABOUT THEM:');
    for (const m of core) lines.push(`- ${m.text}`);
  }
  if (relevant.length) {
    if (lines.length) lines.push('');
    lines.push('RELEVANT TO RIGHT NOW:');
    for (const m of relevant) {
      const age = db.daysAgo(m.at);
      const when = age === 0 ? 'today' : age === 1 ? 'yesterday' : `${age}d ago`;
      lines.push(`- [${m.kind}, ${when}] ${m.text}`);
    }
  }
  return lines.join('\n');
}

// --- extraction ------------------------------------------------------------

const EXTRACT_SYSTEM = `You extract durable memories from a conversation for a personal AI companion.

Return ONLY a JSON array. Each element:
{"text": "...", "kind": "fact|preference|emotion|event|relationship|goal|pattern", "subject": "lowercase person or topic", "importance": 1-5}

Rules:
- Write each memory as a standalone third-person statement about the user. "Tarique's sister Dana is starting nursing school in January" — not "she's starting school".
- Only durable things. Skip pleasantries, skip anything true for only the next ten minutes.
- importance 5 is reserved for identity-level facts: family, health, core values, major commitments. Use it rarely.
- importance 1 is for mild colour that is nice to recall but not load-bearing.
- Prefer 0-4 memories per exchange. Return [] when nothing is worth keeping.
- Do not invent. If the user did not say it, it is not a memory.`;

/** Pull memories out of one exchange and store them. Fire-and-forget safe. */
export async function extractFrom(userText, assistantText) {
  if (!userText || userText.length < 12) return [];
  try {
    const res = await callLLM({
      tier: 'utility',
      system: EXTRACT_SYSTEM,
      maxTokens: 700,
      messages: [{
        role: 'user',
        content: `USER SAID:\n${userText}\n\nCOMPANION REPLIED:\n${assistantText || '(nothing yet)'}\n\nExtract memories as JSON.`,
      }],
    });
    const text = res.text || '';
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return [];
    const arr = JSON.parse(match[0]);
    const saved = [];
    for (const item of arr.slice(0, 6)) {
      const m = await remember({ ...item, source: 'extract' });
      if (m) saved.push(m);
    }
    return saved;
  } catch (e) {
    console.warn('[memory] extraction failed', e);
    return [];
  }
}

// --- consolidation ---------------------------------------------------------

const CONSOLIDATE_SYSTEM = `You maintain the memory store of a personal AI companion. You are given numbered memories.

Return ONLY JSON:
{
  "merge":    [{"ids": [1,2], "text": "merged statement", "kind": "...", "subject": "...", "importance": 1-5}],
  "drop":     [ids that are noise, trivially redundant, or no longer true],
  "promote":  [ids that are identity-level and should always be in context],
  "supersede":[{"keep": id, "drop": [ids]}]
}

Guidance:
- Merge only memories about the same specific thing. Keep the merged text specific; do not generalize away detail.
- When two memories contradict, the newer one supersedes — list the older in "drop" via "supersede".
- Drop aggressively: duplicated phrasing, one-off small talk, anything that reads as conversational residue.
- Promote sparingly. Fewer than ten memories should ever be promoted.
- Never invent new facts. Every output must trace to an input memory.`;

/**
 * Housekeeping pass over the memory store: merge duplicates, resolve
 * contradictions, drop noise, promote the identity-level facts to core.
 * Tolan runs this nightly; we run it when the app opens and it's due.
 */
export async function consolidate({ force = false } = {}) {
  const last = await db.getSetting('lastConsolidation', 0);
  const hours = (Date.now() - last) / 3600000;
  if (!force && hours < MEMORY.consolidateEveryHours) {
    return { skipped: true, hours: Math.round(hours) };
  }

  const mems = await db.all('memories');
  if (mems.length < 12) {
    await db.setSetting('lastConsolidation', Date.now());
    return { skipped: true, reason: 'too few memories' };
  }

  // Work on the most recent 120 so the prompt stays bounded.
  const pool = mems.slice(-120);
  const listing = pool
    .map((m, i) => `${i + 1}. [${m.kind}|imp${m.importance}|${m.at.slice(0, 10)}] ${m.text}`)
    .join('\n');

  let plan;
  try {
    const res = await callLLM({
      tier: 'utility',
      system: CONSOLIDATE_SYSTEM,
      maxTokens: 2500,
      messages: [{ role: 'user', content: listing + '\n\nReturn the maintenance JSON.' }],
    });
    const match = (res.text || '').match(/\{[\s\S]*\}/);
    if (!match) throw new Error('no JSON in response');
    plan = JSON.parse(match[0]);
  } catch (e) {
    console.warn('[memory] consolidation failed', e);
    return { error: String(e) };
  }

  const idAt = (n) => pool[Number(n) - 1]?.id;
  const stats = { merged: 0, dropped: 0, promoted: 0 };

  for (const group of plan.merge || []) {
    const ids = (group.ids || []).map(idAt).filter(Boolean);
    if (ids.length < 2 || !group.text) continue;
    await remember({
      text: group.text,
      kind: group.kind || 'fact',
      subject: group.subject || '',
      importance: group.importance || 3,
      source: 'consolidated',
    });
    for (const id of ids) { await db.del('memories', id); stats.merged++; }
  }

  for (const entry of plan.supersede || []) {
    for (const n of entry.drop || []) {
      const id = idAt(n);
      if (id) { await db.del('memories', id); stats.dropped++; }
    }
  }

  for (const n of plan.drop || []) {
    const id = idAt(n);
    if (id) { await db.del('memories', id); stats.dropped++; }
  }

  for (const n of plan.promote || []) {
    const id = idAt(n);
    if (id) { await setCore(id, true); stats.promoted++; }
  }

  await db.setSetting('lastConsolidation', Date.now());
  return stats;
}

// --- insights --------------------------------------------------------------

const INSIGHT_SYSTEM = `You are a personal AI companion looking across weeks of memories about one person,
looking for patterns they probably haven't articulated themselves.

Return ONLY a JSON array of at most 3:
{"title": "six words or fewer", "body": "2-3 sentences, second person, specific, kind", "confidence": "low|medium|high"}

Rules:
- Pattern, not summary. "You commit hardest right after a setback" is an insight. "You've been busy" is not.
- Ground every one in the memories given. Reference the specifics.
- No diagnosis, no pathologizing, no therapy-speak. You are a friend who notices things.
- Return [] rather than reaching for something thin.`;

/** Generate pattern insights from the memory store. */
export async function generateInsights() {
  const mems = await db.all('memories');
  if (mems.length < 20) return [];
  const listing = mems.slice(-100)
    .map((m) => `- [${m.kind}|${m.at.slice(0, 10)}] ${m.text}`).join('\n');
  try {
    const res = await callLLM({
      tier: 'main',
      system: INSIGHT_SYSTEM,
      maxTokens: 900,
      messages: [{ role: 'user', content: listing + '\n\nWhat patterns do you see? JSON array.' }],
    });
    const match = (res.text || '').match(/\[[\s\S]*\]/);
    if (!match) return [];
    const arr = JSON.parse(match[0]);
    const saved = [];
    for (const i of arr.slice(0, 3)) {
      saved.push(await db.add('insights', { ...i, at: new Date().toISOString() }));
    }
    return saved;
  } catch (e) {
    console.warn('[memory] insights failed', e);
    return [];
  }
}
