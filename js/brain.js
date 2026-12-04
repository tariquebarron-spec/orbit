// brain.js — one turn of conversation, start to finish.
//
// Order of operations, mirroring the architecture Tolan described:
//   1. tone router (cheap model) reads the emotional stakes
//   2. route to a model based on stakes, not on cost
//   3. assemble context: persona card + memories + live state + recent tail
//   4. stream the reply, running tools until the model stops asking for them
//   5. afterwards, extract durable memories in the background

import { MEMORY } from './config.js';
import { streamLLM, callLLM } from './llm.js';
import { retrieve, renderMemories, extractFrom } from './memory.js';
import { getPersona, buildPersonaCard, toneGuidance, buildStateBlock } from './persona.js';
import { TOOLS, runTool, dashboard } from './tools.js';
import * as db from './store.js';

// --- the tone router -------------------------------------------------------

const ROUTER_SYSTEM = `Classify the emotional stakes of the user's latest message in a conversation
with their personal AI companion.

Reply with ONE word, nothing else:
crisis       — distress, hopelessness, self-harm, or a genuine emergency
heavy        — grief, fear, shame, conflict, a real setback
celebratory  — good news, a win, pride
reflective   — thinking out loud, uncertain, working something out
logistical   — a request to do or look something up; no emotional weight
casual       — small talk, banter, passing remark`;

const HIGH_STAKES = new Set(['crisis', 'heavy', 'celebratory']);

async function routeTone(userText, history) {
  // A short message with no history is still a first impression — route it up.
  try {
    const res = await callLLM({
      tier: 'utility',
      system: ROUTER_SYSTEM,
      maxTokens: 8,
      temperature: 0,
      messages: [{
        role: 'user',
        content: `Recent context:\n${history.slice(-4).map((m) => `${m.role}: ${m.text}`).join('\n')}\n\nLatest from user:\n${userText}`,
      }],
    });
    const word = (res.text || '').trim().toLowerCase().split(/\s+/)[0];
    return ['crisis', 'heavy', 'celebratory', 'reflective', 'logistical', 'casual'].includes(word)
      ? word : 'casual';
  } catch {
    return 'casual'; // never let the router block a turn
  }
}

// Tolan's rule: stakes, not cost. Returns a tier; llm.js resolves the tier to
// whatever model the active provider uses for it.
function pickTier(tone, turnCount) {
  if (tone === 'crisis') return 'deep';
  // The first few days of a relationship are load-bearing; spend there.
  if (turnCount < 8) return 'deep';
  if (HIGH_STAKES.has(tone)) return 'main';
  return 'main';
}

// --- context assembly ------------------------------------------------------

const BASE_RULES = `You are a companion app running on the user's own phone. You have tools that read and
write their real data — people, tasks, habits, goals, deals, journal, memories. Use them rather than
asking the user to repeat things you could look up.

When they tell you something durable about themselves or someone in their life, save it with
save_memory. When they mention being in touch with someone, log it with update_person. Do this
quietly as part of the conversation; do not narrate your own bookkeeping.

Do not announce that you are "checking" or "looking that up" — just do it and answer.`;

async function assembleSystem({ persona, tone, memories, dash }) {
  // Stable prefix first (cheap to cache), volatile tail last.
  return [
    buildPersonaCard(persona),
    '',
    BASE_RULES,
    '',
    renderMemories(memories) || 'You have not learned anything about them yet. Be curious.',
    '',
    buildStateBlock({ dash }),
    '',
    toneGuidance(tone),
  ].join('\n');
}

// --- conversation history --------------------------------------------------

export async function loadHistory(n = MEMORY.recentTurns) {
  const rows = await db.recent('messages', n);
  return rows.reverse().map((r) => ({ role: r.role, text: r.text, at: r.at }));
}

async function saveMessage(role, text) {
  return db.add('messages', { role, text, at: new Date().toISOString() });
}

// --- the turn --------------------------------------------------------------

/**
 * Run one turn.
 *
 * @param {string} userText
 * @param {object} cb  callbacks:
 *   onTone(tone)         — as soon as stakes are known (drives the character)
 *   onDelta(chunk)       — streamed text
 *   onToolStart(name)    — a tool is about to run
 *   onToolDone(name,res) — tool finished
 *   onDone(fullText)     — reply complete
 *   onError(err)
 */
export async function turn(userText, cb = {}) {
  const t0 = performance.now();
  const stages = {};

  const [persona, history, dash] = await Promise.all([
    getPersona(), loadHistory(), dashboard(),
  ]);

  await saveMessage('user', userText);

  // 1. tone
  const tone = await routeTone(userText, history);
  stages.router = Math.round(performance.now() - t0);
  cb.onTone?.(tone);

  // 2. memory retrieval, keyed on the last couple of user turns
  const queryText = [...history.filter((m) => m.role === 'user').slice(-2).map((m) => m.text), userText].join(' ');
  const memories = await retrieve(queryText);
  stages.memory = Math.round(performance.now() - t0);

  // 3. prompt
  const system = await assembleSystem({ persona, tone, memories, dash });
  const turnCount = (await db.all('messages')).length;
  const tier = pickTier(tone, turnCount);

  // If a turn errored after the user message was saved, history can end up
  // with two messages in a row from the same role. Merge them rather than
  // sending a malformed conversation.
  const messages = [];
  for (const m of [...history.map((m) => ({ role: m.role, content: m.text })),
                   { role: 'user', content: userText }]) {
    if (!m.content) continue;
    const prev = messages[messages.length - 1];
    if (prev && prev.role === m.role && typeof prev.content === 'string') {
      prev.content += '\n\n' + m.content;
    } else {
      messages.push(m);
    }
  }
  // The API expects the conversation to start with the user.
  while (messages.length && messages[0].role !== 'user') messages.shift();

  // 4. stream, with a tool loop
  let fullText = '';
  let firstTokenAt = null;

  try {
    for (let hop = 0; hop < 5; hop++) {
      const res = await streamLLM({
        tier,
        system,
        messages,
        tools: TOOLS,
        maxTokens: 1400,
        onDelta: (chunk) => {
          if (firstTokenAt === null) {
            firstTokenAt = Math.round(performance.now() - t0);
            stages.firstToken = firstTokenAt;
          }
          fullText += chunk;
          cb.onDelta?.(chunk);
        },
      });

      if (res.stopReason !== 'tool_use' || !res.toolUses.length) break;

      // The model wants to act. Run every requested tool, feed results back.
      messages.push({ role: 'assistant', content: res.content });
      const results = [];
      for (const tu of res.toolUses) {
        cb.onToolStart?.(tu.name, tu.input);
        const out = await runTool(tu.name, tu.input);
        cb.onToolDone?.(tu.name, out);
        results.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: JSON.stringify(out).slice(0, 6000),
        });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e) {
    cb.onError?.(e);
    throw e;
  }

  stages.total = Math.round(performance.now() - t0);

  const text = fullText.trim();
  if (text) await saveMessage('assistant', text);
  cb.onDone?.(text, { tone, tier, stages });

  // 5. background memory extraction — never blocks the reply
  extractFrom(userText, text).then((saved) => {
    if (saved.length) cb.onMemories?.(saved);
  }).catch(() => {});

  // Keep a rolling latency log; Tolan found drift from 2.0s to 2.5s hurt
  // every product metric, and you only catch that if you measure it.
  db.getSetting('latency', []).then((log) => {
    const next = [...log, { at: Date.now(), ...stages, tone, tier }].slice(-80);
    db.setSetting('latency', next);
  });

  return { text, tone, tier, stages };
}

/**
 * A proactive opening line — used for the morning intention, the evening
 * reflection, and the "what's on my mind" card. The companion speaks first.
 */
export async function speakFirst(kind) {
  const [persona, dash, history] = await Promise.all([
    getPersona(), dashboard(), loadHistory(6),
  ]);
  const memories = await retrieve(
    history.map((m) => m.text).join(' ') || 'their life right now', 10);

  const briefs = {
    morning: `It is morning. Open the day with them. One short paragraph, max three sentences.
Suggest a single intention for today, drawn from what they are actually working toward and who they are
out of touch with. Not a list. Not a summary of their data. One specific thing, and why you picked it.`,
    evening: `It is evening. Close the day with them. Two or three sentences.
Ask about the one thing from today that you are most genuinely curious about, given what you know.`,
    nudge: `Say the one thing that is most on your mind about them right now — an overdue person, a
habit that slipped, a goal going quiet, or something you have been wondering about. Two sentences.
Make it feel like it came from you noticing, not from a reminder firing.`,
    firstRun: `This is the very first thing you have ever said to them. Introduce yourself briefly —
who you are, where you are from, that you will remember things. Then ask one real question to begin.
Four sentences at most. Do not list your features.`,
  };

  const system = [
    buildPersonaCard(persona),
    '',
    renderMemories(memories),
    '',
    buildStateBlock({ dash }),
    '',
    `YOU ARE SPEAKING FIRST, UNPROMPTED. ${briefs[kind] || briefs.nudge}`,
  ].join('\n');

  const res = await callLLM({
    tier: kind === 'firstRun' ? 'deep' : 'main',
    system,
    maxTokens: 400,
    messages: [{ role: 'user', content: '(Speak first.)' }],
  });
  const text = (res.text || '').trim();
  if (text) await saveMessage('assistant', text);
  return text;
}

/** Ask the companion to write today's journal entry. */
export async function writeTodaysJournal() {
  const [persona, dash] = await Promise.all([getPersona(), dashboard()]);
  const today = db.todayKey();
  const msgs = (await db.all('messages')).filter((m) => m.at.slice(0, 10) === today);
  if (msgs.length < 2) return null;

  const memories = await retrieve(msgs.map((m) => m.text).join(' '), 10);
  const system = [
    buildPersonaCard(persona),
    '',
    renderMemories(memories),
    '',
    buildStateBlock({ dash }),
    '',
    `Write today's journal entry about them, in your own voice, as their companion.
Two to four short paragraphs. What you noticed, what seemed to actually matter, what you are
wondering about. Specific, not a summary. Warm, not sentimental. Then call write_journal to save it.`,
  ].join('\n');

  const transcript = msgs.map((m) => `${m.role}: ${m.text}`).join('\n').slice(-8000);
  const res = await callLLM({
    tier: 'main',
    system,
    maxTokens: 1200,
    tools: TOOLS.filter((t) => t.name === 'write_journal'),
    messages: [{ role: 'user', content: `Today's conversations:\n\n${transcript}\n\nWrite the entry.` }],
  });

  for (const tu of res.toolUses) await runTool(tu.name, tu.input);
  return res.toolUses[0]?.input?.entry || res.text;
}
