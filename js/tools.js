// tools.js — what the companion can actually DO.
//
// This is the difference between a chatbot and an assistant. Every tool here
// writes to your local database. Add your own: append a definition to TOOLS
// and a matching handler to HANDLERS, and the companion can use it immediately.

import * as db from './store.js';
import { remember } from './memory.js';
import { CADENCE, PIPELINE_STAGES } from './config.js';

export const TOOLS = [
  {
    name: 'save_memory',
    description: 'Store something durable about the user that you should recall in future conversations. Use for identity-level facts, preferences, ongoing situations. Do not use for trivia or anything true only today.',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Standalone third-person statement about the user.' },
        kind: { type: 'string', enum: ['fact', 'preference', 'emotion', 'event', 'relationship', 'goal', 'pattern'] },
        subject: { type: 'string', description: 'Person or topic this is about, lowercase.' },
        importance: { type: 'integer', minimum: 1, maximum: 5, description: '5 only for identity-level facts.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'add_person',
    description: 'Add someone to the user\'s relationship CRM. Use when a new person comes up who the user clearly wants to keep track of.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        tier: { type: 'string', enum: Object.keys(CADENCE), description: 'How close, or client/prospect for business contacts.' },
        relationship: { type: 'string', description: 'e.g. "sister", "former manager", "client at Acme"' },
        context: { type: 'string', description: 'How they met, shared history, who this person is.' },
        matters: { type: 'string', description: 'What this person actually cares about — use this when deciding what to ask them about.' },
        company: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_person',
    description: 'Update an existing person\'s record, or log that the user was in contact with them.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of an existing person.' },
        tier: { type: 'string', enum: Object.keys(CADENCE) },
        relationship: { type: 'string' },
        context: { type: 'string' },
        matters: { type: 'string' },
        company: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        note: { type: 'string', description: 'Append a dated note to their history.' },
        logContact: { type: 'boolean', description: 'True if the user just spoke with or saw this person.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_people',
    description: 'Look up the user\'s people. Use before claiming you do not know someone, and to answer questions about who they are overdue with.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Name or partial name to search for. Omit to list everyone.' },
        overdueOnly: { type: 'boolean', description: 'Only people past their contact cadence.' },
        tier: { type: 'string' },
      },
    },
  },
  {
    name: 'add_task',
    description: 'Create a task for the user.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        due: { type: 'string', description: 'YYYY-MM-DD, or omit.' },
        notes: { type: 'string' },
        personName: { type: 'string', description: 'Link it to someone in the CRM.' },
        priority: { type: 'string', enum: ['low', 'normal', 'high'] },
      },
      required: ['title'],
    },
  },
  {
    name: 'complete_task',
    description: 'Mark a task done by its title or id.',
    input_schema: {
      type: 'object',
      properties: { title: { type: 'string' }, id: { type: 'integer' } },
    },
  },
  {
    name: 'list_tasks',
    description: 'Read the user\'s tasks. Use this before telling them what is on their plate.',
    input_schema: {
      type: 'object',
      properties: {
        includeDone: { type: 'boolean' },
        dueBefore: { type: 'string', description: 'YYYY-MM-DD' },
      },
    },
  },
  {
    name: 'add_habit',
    description: 'Start tracking a recurring behaviour the user wants to build or keep.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        cadence: { type: 'string', enum: ['daily', 'weekdays', 'weekly'] },
        why: { type: 'string', description: 'The user\'s own reason. Quote them. This gets read back to them on hard days.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'log_habit',
    description: 'Record that the user did a habit (today unless a day is given).',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        day: { type: 'string', description: 'YYYY-MM-DD' },
        skipped: { type: 'boolean', description: 'True to log an explicit miss rather than a completion.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'add_goal',
    description: 'Record something the user is working toward over weeks or months.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        why: { type: 'string' },
        target: { type: 'string', description: 'YYYY-MM-DD or a plain-language horizon.' },
        measure: { type: 'string', description: 'How they will know it happened.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'add_deal',
    description: 'Track a business opportunity in the pipeline.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        personName: { type: 'string' },
        value: { type: 'number' },
        stage: { type: 'string', enum: PIPELINE_STAGES },
        nextStep: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_deal',
    description: 'Move a deal along or change its details.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        stage: { type: 'string', enum: PIPELINE_STAGES },
        value: { type: 'number' },
        nextStep: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'write_journal',
    description: 'Write today\'s journal entry, in your own voice, about the user\'s day. Written from your perspective as their companion — what you noticed, what seemed to matter. Not a transcript.',
    input_schema: {
      type: 'object',
      properties: {
        entry: { type: 'string', description: '2-5 short paragraphs, your voice, warm and specific.' },
        mood: { type: 'string', description: 'One word for the texture of their day.' },
        day: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
      },
      required: ['entry'],
    },
  },
  {
    name: 'get_dashboard',
    description: 'Read the current state of the user\'s life: overdue people, open tasks, habit streaks, active goals, open deals. Call this when they ask what is going on, or at the start of a check-in.',
    input_schema: { type: 'object', properties: {} },
  },
];

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function findPerson(name) {
  if (!name) return null;
  const people = await db.all('people');
  const n = name.toLowerCase().trim();
  return people.find((p) => p.name.toLowerCase() === n)
      || people.find((p) => p.name.toLowerCase().includes(n))
      || people.find((p) => n.includes(p.name.toLowerCase().split(' ')[0]));
}

function cadenceDays(tier) {
  return CADENCE[tier] ?? CADENCE.regular;
}

export async function overduePeople() {
  const people = await db.all('people');
  const out = [];
  for (const p of people) {
    const since = db.daysAgo(p.lastContact);
    const limit = cadenceDays(p.tier);
    if (since === null || since >= limit) {
      out.push({ ...p, daysSince: since, cadence: limit, over: since === null ? 999 : since - limit });
    }
  }
  return out.sort((a, b) => b.over - a.over);
}

export async function habitStreak(habitId) {
  const rows = (await db.byIndex('checkins', 'habitId', habitId))
    .filter((r) => !r.skipped)
    .map((r) => r.day).sort();
  if (!rows.length) return 0;
  const set = new Set(rows);
  let streak = 0;
  const d = new Date();
  // Allow today to be unticked without breaking the streak.
  if (!set.has(db.todayKey(d))) d.setDate(d.getDate() - 1);
  while (set.has(db.todayKey(d))) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}

export async function dashboard() {
  const [tasks, habits, goals, deals] = await Promise.all([
    db.all('tasks'), db.all('habits'), db.all('goals'), db.all('deals'),
  ]);
  const overdue = await overduePeople();
  const today = db.todayKey();
  const habitRows = [];
  for (const h of habits) {
    const checks = await db.byIndex('checkins', 'habitId', h.id);
    habitRows.push({
      name: h.name,
      why: h.why,
      cadence: h.cadence,
      streak: await habitStreak(h.id),
      doneToday: checks.some((c) => c.day === today && !c.skipped),
    });
  }
  return {
    today,
    openTasks: tasks.filter((t) => !t.done).map((t) => ({
      id: t.id, title: t.title, due: t.due, priority: t.priority,
    })),
    overdueTasks: tasks.filter((t) => !t.done && t.due && t.due < today).length,
    peopleOverdue: overdue.slice(0, 8).map((p) => ({
      name: p.name, relationship: p.relationship, tier: p.tier,
      daysSince: p.daysSince, matters: p.matters,
    })),
    habits: habitRows,
    goals: goals.filter((g) => g.status !== 'done').map((g) => ({
      title: g.title, why: g.why, target: g.target, measure: g.measure,
    })),
    deals: deals.filter((d) => !['won', 'lost'].includes(d.stage)).map((d) => ({
      title: d.title, stage: d.stage, value: d.value, nextStep: d.nextStep,
    })),
  };
}

const HANDLERS = {
  async save_memory(input) {
    const m = await remember({ ...input, source: 'tool' });
    return { ok: true, saved: m?.text };
  },

  async add_person(input) {
    const existing = await findPerson(input.name);
    if (existing) {
      Object.assign(existing, { ...input, name: existing.name });
      await db.put('people', existing);
      return { ok: true, updated: existing.name, note: 'Person already existed; updated instead.' };
    }
    const p = await db.add('people', {
      name: input.name,
      tier: input.tier || 'regular',
      relationship: input.relationship || '',
      context: input.context || '',
      matters: input.matters || '',
      company: input.company || '',
      email: input.email || '',
      phone: input.phone || '',
      notes: [],
      lastContact: null,
      createdAt: new Date().toISOString(),
    });
    return { ok: true, added: p.name, id: p.id };
  },

  async update_person(input) {
    const p = await findPerson(input.name);
    if (!p) return { ok: false, error: `No person named "${input.name}". Use add_person first.` };
    for (const f of ['tier', 'relationship', 'context', 'matters', 'company', 'email', 'phone']) {
      if (input[f] !== undefined) p[f] = input[f];
    }
    if (input.note) {
      p.notes = p.notes || [];
      p.notes.push({ at: new Date().toISOString(), text: input.note });
    }
    if (input.logContact) {
      p.lastContact = new Date().toISOString();
      await db.add('touches', { personId: p.id, at: p.lastContact, note: input.note || '' });
    }
    await db.put('people', p);
    return { ok: true, updated: p.name, lastContact: p.lastContact };
  },

  async list_people(input = {}) {
    let people = await db.all('people');
    if (input.query) {
      const q = input.query.toLowerCase();
      people = people.filter((p) =>
        p.name.toLowerCase().includes(q) ||
        (p.company || '').toLowerCase().includes(q) ||
        (p.relationship || '').toLowerCase().includes(q));
    }
    if (input.tier) people = people.filter((p) => p.tier === input.tier);
    let rows = people.map((p) => ({
      name: p.name, tier: p.tier, relationship: p.relationship,
      company: p.company, matters: p.matters, context: p.context,
      daysSinceContact: db.daysAgo(p.lastContact),
      cadenceDays: cadenceDays(p.tier),
    }));
    if (input.overdueOnly) {
      rows = rows.filter((r) => r.daysSinceContact === null || r.daysSinceContact >= r.cadenceDays);
    }
    return { count: rows.length, people: rows.slice(0, 40) };
  },

  async add_task(input) {
    const person = input.personName ? await findPerson(input.personName) : null;
    const t = await db.add('tasks', {
      title: input.title,
      due: input.due || null,
      notes: input.notes || '',
      priority: input.priority || 'normal',
      personId: person?.id || null,
      done: 0,
      createdAt: new Date().toISOString(),
    });
    return { ok: true, added: t.title, id: t.id, linkedTo: person?.name || null };
  },

  async complete_task(input) {
    const tasks = await db.all('tasks');
    const t = input.id
      ? tasks.find((x) => x.id === input.id)
      : tasks.find((x) => !x.done && x.title.toLowerCase().includes((input.title || '').toLowerCase()));
    if (!t) return { ok: false, error: 'No matching open task.' };
    t.done = 1;
    t.doneAt = new Date().toISOString();
    await db.put('tasks', t);
    return { ok: true, completed: t.title };
  },

  async list_tasks(input = {}) {
    let tasks = await db.all('tasks');
    if (!input.includeDone) tasks = tasks.filter((t) => !t.done);
    if (input.dueBefore) tasks = tasks.filter((t) => t.due && t.due <= input.dueBefore);
    return {
      count: tasks.length,
      tasks: tasks.slice(0, 50).map((t) => ({
        id: t.id, title: t.title, due: t.due, priority: t.priority, done: !!t.done,
      })),
    };
  },

  async add_habit(input) {
    const existing = (await db.all('habits')).find(
      (h) => h.name.toLowerCase() === input.name.toLowerCase());
    if (existing) return { ok: true, note: 'Already tracking that.', name: existing.name };
    const h = await db.add('habits', {
      name: input.name,
      cadence: input.cadence || 'daily',
      why: input.why || '',
      createdAt: new Date().toISOString(),
    });
    return { ok: true, added: h.name, id: h.id };
  },

  async log_habit(input) {
    const h = (await db.all('habits')).find(
      (x) => x.name.toLowerCase().includes(input.name.toLowerCase()));
    if (!h) return { ok: false, error: `Not tracking a habit called "${input.name}". Use add_habit first.` };
    const day = input.day || db.todayKey();
    const existing = (await db.byIndex('checkins', 'habitId', h.id)).find((c) => c.day === day);
    if (existing) {
      existing.skipped = !!input.skipped;
      await db.put('checkins', existing);
    } else {
      await db.add('checkins', { habitId: h.id, day, skipped: !!input.skipped, at: new Date().toISOString() });
    }
    return { ok: true, habit: h.name, day, streak: await habitStreak(h.id) };
  },

  async add_goal(input) {
    const g = await db.add('goals', {
      title: input.title,
      why: input.why || '',
      target: input.target || '',
      measure: input.measure || '',
      status: 'active',
      createdAt: new Date().toISOString(),
    });
    return { ok: true, added: g.title, id: g.id };
  },

  async add_deal(input) {
    const person = input.personName ? await findPerson(input.personName) : null;
    const d = await db.add('deals', {
      title: input.title,
      personId: person?.id || null,
      value: input.value || 0,
      stage: input.stage || 'lead',
      nextStep: input.nextStep || '',
      notes: input.notes || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    return { ok: true, added: d.title, id: d.id, linkedTo: person?.name || null };
  },

  async update_deal(input) {
    const deals = await db.all('deals');
    const d = deals.find((x) => x.title.toLowerCase().includes((input.title || '').toLowerCase()));
    if (!d) return { ok: false, error: 'No matching deal.' };
    for (const f of ['stage', 'value', 'nextStep', 'notes']) {
      if (input[f] !== undefined) d[f] = input[f];
    }
    d.updatedAt = new Date().toISOString();
    await db.put('deals', d);
    return { ok: true, updated: d.title, stage: d.stage };
  },

  async write_journal(input) {
    const day = input.day || db.todayKey();
    const existing = (await db.byIndex('journal', 'day', day))[0];
    if (existing) {
      existing.entry = input.entry;
      existing.mood = input.mood || existing.mood;
      existing.updatedAt = new Date().toISOString();
      await db.put('journal', existing);
      return { ok: true, note: 'Rewrote today\'s entry.', day };
    }
    await db.add('journal', {
      day, entry: input.entry, mood: input.mood || '',
      at: new Date().toISOString(),
    });
    return { ok: true, day };
  },

  async get_dashboard() {
    return dashboard();
  },
};

/** Run one tool call and return a result object for the API. */
export async function runTool(name, input) {
  const fn = HANDLERS[name];
  if (!fn) return { ok: false, error: `Unknown tool: ${name}` };
  try {
    return await fn(input || {});
  } catch (e) {
    console.warn('[tools] failed', name, e);
    return { ok: false, error: String(e.message || e) };
  }
}
