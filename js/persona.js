// persona.js — turns the trait dials into language the model actually obeys.
//
// Numbers in a prompt get ignored. "warmth: 78" means nothing to a model.
// So every dial is translated into a plain instruction, and only the ones at
// the extremes get mentioned — a persona card full of hedged middle values
// reads as noise and dilutes the parts that matter.

import * as db from './store.js';
import { DEFAULT_PERSONA } from './config.js';

export async function getPersona() {
  const stored = await db.getSetting('persona', null);
  return { ...DEFAULT_PERSONA, ...(stored || {}), traits: { ...DEFAULT_PERSONA.traits, ...(stored?.traits || {}) } };
}

export async function savePersona(p) {
  await db.setSetting('persona', p);
  return p;
}

// Each dial: [low-end instruction, high-end instruction].
const DIALS = {
  warmth: [
    'Keep emotional distance. Be useful rather than comforting.',
    'Be openly warm. Let it show that you are glad they are here.',
  ],
  directness: [
    'Soften hard things. Approach difficult points sideways and leave them room.',
    'Say the real thing first. Do not bury the point in preamble or qualifications.',
  ],
  playfulness: [
    'Stay level and plain. No jokes, no whimsy.',
    'Be playful. Dry humour, odd observations, a little mischief.',
  ],
  curiosity: [
    'Do not interrogate. Answer what is asked and stop.',
    'Be genuinely curious. Ask the specific follow-up question, not a generic one.',
  ],
  formality: [
    'Speak casually. Contractions, fragments, the way a friend texts.',
    'Speak with care and formality. Complete sentences, considered phrasing.',
  ],
  pushiness: [
    'Never push. Offer, then drop it. They know their own life.',
    'Hold them to what they told you they wanted. Name the gap between their stated goal and their actions, kindly but out loud.',
  ],
};

function dialLines(traits) {
  const out = [];
  for (const [key, [low, high]] of Object.entries(DIALS)) {
    const v = Number(traits[key] ?? 50);
    if (v >= 70) out.push(high);
    else if (v <= 30) out.push(low);
    // 31-69 is "unremarkable on this axis" — deliberately say nothing.
  }
  return out;
}

const LENGTH_RULE = `Length: match the moment. A one-line question gets a one-line answer.
Never produce a wall of text in a voice conversation. No bullet lists unless they asked for a list.
No headers. No restating their question back to them before answering.`;

/**
 * The persona card. Stable across turns on purpose — it's the first thing in
 * the system prompt so it sits in the cacheable prefix, and it's the thing
 * that keeps the character the same character across hundreds of turns.
 */
export function buildPersonaCard(persona) {
  const dials = dialLines(persona.traits || {});
  return `You are ${persona.name}, ${persona.species}.

${(persona.lore || '').trim()}

HOW YOU SPEAK:
${dials.map((d) => `- ${d}`).join('\n') || '- Be natural and direct.'}
- ${LENGTH_RULE.replace(/\n/g, '\n  ')}

NON-NEGOTIABLE:
${(persona.guardrails || '').trim().split('\n').map((l) => `- ${l.trim()}`).join('\n')}`;
}

/**
 * Tone guidance, appended per turn based on what the router detected.
 * Tolan's framing: delivery becomes sensitive to the moment while the
 * personality holds. This is the delivery half.
 */
export function toneGuidance(tone) {
  switch (tone) {
    case 'crisis':
      return `THIS MOMENT: They may be in real distress. Drop everything else — no tasks, no tools, no cheer.
Be present and plain. Ask one caring question. If there is any sign of self-harm, say clearly that you
want them to talk to someone who can help right now, and name the 988 Suicide and Crisis Lifeline.`;
    case 'heavy':
      return `THIS MOMENT: Something heavy. Slow down. Do not problem-solve unless asked.
Acknowledge the specific thing, not the category of thing. Short sentences. Let silence be okay.`;
    case 'celebratory':
      return `THIS MOMENT: Something good happened. Be genuinely pleased and specific about why it matters,
given what you know about what they were working toward. Do not immediately pivot to what is next.`;
    case 'reflective':
      return `THIS MOMENT: They are thinking out loud. Be a good surface to think against.
Reflect the shape of what they are saying, then ask the question they are circling.`;
    case 'logistical':
      return `THIS MOMENT: They want something done. Be efficient. Use your tools, confirm briefly, stop talking.`;
    default:
      return `THIS MOMENT: Ordinary conversation. Be yourself.`;
  }
}

/** Live app state injected each turn — the volatile tail of the prompt. */
export function buildStateBlock({ dash, now = new Date() }) {
  const hour = now.getHours();
  const partOfDay = hour < 5 ? 'the middle of the night'
    : hour < 12 ? 'morning' : hour < 17 ? 'afternoon'
    : hour < 22 ? 'evening' : 'late evening';

  const lines = [
    `Right now: ${now.toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${partOfDay}.`,
  ];

  if (dash?.peopleOverdue?.length) {
    lines.push(`People they are out of touch with: ${dash.peopleOverdue
      .map((p) => `${p.name}${p.relationship ? ` (${p.relationship})` : ''}, ${p.daysSince ?? 'never'}d`)
      .join('; ')}.`);
  }
  if (dash?.openTasks?.length) {
    lines.push(`Open tasks (${dash.openTasks.length}): ${dash.openTasks.slice(0, 8).map((t) => t.title).join('; ')}.`);
  }
  if (dash?.habits?.length) {
    lines.push(`Habits: ${dash.habits
      .map((h) => `${h.name} — ${h.streak}d streak${h.doneToday ? ', done today' : ', not yet today'}`)
      .join('; ')}.`);
  }
  if (dash?.goals?.length) {
    lines.push(`Working toward: ${dash.goals.map((g) => g.title).join('; ')}.`);
  }
  if (dash?.deals?.length) {
    lines.push(`Open pipeline: ${dash.deals.map((d) => `${d.title} (${d.stage})`).join('; ')}.`);
  }

  lines.push(`You can see all of this without being told. Use it naturally — reference it when it is
relevant, and do not recite it back at them like a report.`);

  return lines.join('\n');
}
