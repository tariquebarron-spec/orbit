// ui.js — rendering and interaction. No model calls here; app.js wires those.

import * as db from './store.js';
import { CADENCE, CADENCE_LABELS, PIPELINE_STAGES } from './config.js';
import { overduePeople, habitStreak, dashboard } from './tools.js';
import * as proactive from './proactive.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------------------
// toast + modal
// ---------------------------------------------------------------------------

let toastTimer;
export function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/**
 * Show a form modal. `fields` is an array of
 * {name, label, type, value, placeholder, options, rows}
 * Resolves with an object of values, or null if cancelled.
 */
export function formModal(title, fields, okLabel = 'Save') {
  return new Promise((resolve) => {
    const modal = $('#modal');
    $('#modalTitle').textContent = title;
    $('#modalOk').textContent = okLabel;
    const body = $('#modalBody');
    body.innerHTML = fields.map((f) => {
      const id = `mf_${f.name}`;
      if (f.type === 'select') {
        return `<div class="field"><label for="${id}">${esc(f.label)}</label>
          <select id="${id}" data-name="${f.name}">${(f.options || []).map((o) => {
            const val = typeof o === 'string' ? o : o.value;
            const lab = typeof o === 'string' ? o : o.label;
            return `<option value="${esc(val)}"${val === f.value ? ' selected' : ''}>${esc(lab)}</option>`;
          }).join('')}</select></div>`;
      }
      if (f.type === 'textarea') {
        return `<div class="field"><label for="${id}">${esc(f.label)}</label>
          <textarea id="${id}" data-name="${f.name}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea></div>`;
      }
      return `<div class="field"><label for="${id}">${esc(f.label)}</label>
        <input id="${id}" data-name="${f.name}" type="${f.type || 'text'}"
          value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}">
        ${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
    }).join('');

    modal.hidden = false;
    const first = body.querySelector('input, textarea, select');
    setTimeout(() => first?.focus(), 80);

    const close = (result) => {
      modal.hidden = true;
      $('#modalOk').onclick = null;
      $('#modalCancel').onclick = null;
      modal.onclick = null;
      resolve(result);
    };
    $('#modalOk').onclick = () => {
      const out = {};
      for (const n of $$('[data-name]', body)) out[n.dataset.name] = n.value.trim();
      close(out);
    };
    $('#modalCancel').onclick = () => close(null);
    modal.onclick = (e) => { if (e.target === modal) close(null); };
  });
}

export function confirmModal(title, message, okLabel = 'Confirm') {
  return new Promise((resolve) => {
    const modal = $('#modal');
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = `<p class="hint" style="font-size:14px;color:var(--ink-2)">${esc(message)}</p>`;
    $('#modalOk').textContent = okLabel;
    modal.hidden = false;
    const close = (v) => { modal.hidden = true; resolve(v); };
    $('#modalOk').onclick = () => close(true);
    $('#modalCancel').onclick = () => close(false);
    modal.onclick = (e) => { if (e.target === modal) close(false); };
  });
}

// ---------------------------------------------------------------------------
// transcript
// ---------------------------------------------------------------------------

export function addBubble(role, text, cls = '') {
  const tr = $('#transcript');
  const b = document.createElement('div');
  b.className = `bubble ${role} ${cls}`.trim();
  b.textContent = text;
  tr.append(b);
  tr.scrollTop = tr.scrollHeight;
  return b;
}

export function scrollTranscript() {
  const tr = $('#transcript');
  tr.scrollTop = tr.scrollHeight;
}

export async function renderTranscript(limit = 40) {
  const rows = (await db.recent('messages', limit)).reverse();
  const tr = $('#transcript');
  tr.innerHTML = '';
  if (!rows.length) return;
  for (const r of rows) addBubble(r.role, r.text);
  scrollTranscript();
}

// ---------------------------------------------------------------------------
// TODAY
// ---------------------------------------------------------------------------

export async function renderToday() {
  $('#todayDate').textContent = new Date().toLocaleDateString(undefined,
    { weekday: 'long', month: 'short', day: 'numeric' });

  // Proactive cards
  const cards = await proactive.pendingCards();
  const cardBox = $('#cards');
  cardBox.innerHTML = cards.map((c) => `
    <div class="card" data-type="${c.type}" ${c.personId ? `data-person="${c.personId}"` : ''}>
      <div class="card-title">${esc(c.title)}</div>
      <div class="card-body">${esc(c.body)}</div>
      ${c.hint ? `<div class="card-hint">${esc(c.hint)}</div>` : ''}
      ${c.type === 'person' ? `<div class="btn-row">
        <button class="btn btn-ghost btn-sm" data-act="logged">I reached out</button>
        <button class="btn btn-ghost btn-sm" data-act="ask">Help me reach out</button>
      </div>` : ''}
    </div>`).join('');

  // Tasks
  const tasks = (await db.all('tasks')).filter((t) => !t.done)
    .sort((a, b) => (a.due || '9999') .localeCompare(b.due || '9999'));
  const today = db.todayKey();
  const people = await db.all('people');
  $('#taskList').innerHTML = tasks.length ? tasks.map((t) => {
    const late = t.due && t.due < today;
    const who = t.personId ? people.find((p) => p.id === t.personId)?.name : null;
    return `<div class="row ${late ? 'flag' : ''}" data-task="${t.id}">
      <button class="check" data-act="done" aria-label="Complete">
        <svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg></button>
      <div class="row-main">
        <div class="row-title">${esc(t.title)}</div>
        <div class="row-sub">${t.due ? `${late ? 'Overdue — ' : 'Due '}${esc(t.due)}` : 'No date'}${who ? ` · <em>${esc(who)}</em>` : ''}${t.notes ? ` · ${esc(t.notes)}` : ''}</div>
      </div>
      ${t.priority === 'high' ? '<div class="row-right"><span class="pill over">high</span></div>' : ''}
    </div>`;
  }).join('') : '<p class="empty">Nothing open. Tell your companion what needs doing and it will add it.</p>';

  // Habits
  const habits = await db.all('habits');
  const rows = [];
  for (const h of habits) {
    const checks = await db.byIndex('checkins', 'habitId', h.id);
    const doneToday = checks.some((c) => c.day === today && !c.skipped);
    const streak = await habitStreak(h.id);
    const last7 = [...Array(7)].map((_, i) => {
      const d = new Date(); d.setDate(d.getDate() - (6 - i));
      const key = db.todayKey(d);
      return checks.some((c) => c.day === key && !c.skipped);
    });
    rows.push(`<div class="row" data-habit="${h.id}">
      <button class="check ${doneToday ? 'on' : ''}" data-act="tick" aria-label="Log today">
        <svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg></button>
      <div class="row-main">
        <div class="row-title">${esc(h.name)}</div>
        ${h.why ? `<div class="row-sub">${esc(h.why)}</div>` : ''}
        <div class="streak-dots">${last7.map((on) => `<i class="${on ? 'on' : ''}"></i>`).join('')}</div>
      </div>
      <div class="row-right">${streak ? `<span class="pill streak">${streak}d</span>` : ''}</div>
    </div>`);
  }
  $('#habitList').innerHTML = rows.join('') ||
    '<p class="empty">No habits tracked yet.</p>';

  // Goals
  const goals = (await db.all('goals')).filter((g) => g.status !== 'done');
  $('#goalList').innerHTML = goals.length ? goals.map((g) => `
    <div class="row clickable" data-goal="${g.id}">
      <div class="row-main">
        <div class="row-title">${esc(g.title)}</div>
        <div class="row-sub">${g.why ? esc(g.why) : ''}${g.target ? ` · by ${esc(g.target)}` : ''}${g.measure ? ` · ${esc(g.measure)}` : ''}</div>
      </div>
      <div class="row-right"><button class="btn btn-ghost btn-sm" data-act="goal-done">Done</button></div>
    </div>`).join('') : '<p class="empty">No active goals.</p>';
}

// ---------------------------------------------------------------------------
// PEOPLE
// ---------------------------------------------------------------------------

export async function renderPeople(query = '') {
  const people = await db.all('people');
  const overdue = await overduePeople();
  const overdueIds = new Set(overdue.map((p) => p.id));
  const q = query.toLowerCase().trim();

  const filtered = people.filter((p) => !q ||
    p.name.toLowerCase().includes(q) ||
    (p.company || '').toLowerCase().includes(q) ||
    (p.relationship || '').toLowerCase().includes(q) ||
    (p.matters || '').toLowerCase().includes(q));

  const order = Object.keys(CADENCE);
  filtered.sort((a, b) => {
    const ao = overdueIds.has(a.id) ? 0 : 1;
    const bo = overdueIds.has(b.id) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    const at = order.indexOf(a.tier), bt = order.indexOf(b.tier);
    if (at !== bt) return at - bt;
    return a.name.localeCompare(b.name);
  });

  $('#peopleList').innerHTML = filtered.length ? filtered.map((p) => {
    const since = db.daysAgo(p.lastContact);
    const limit = CADENCE[p.tier] ?? CADENCE.regular;
    const isOver = since === null || since >= limit;
    return `<div class="row clickable ${isOver ? 'flag' : ''}" data-person="${p.id}">
      <div class="row-main">
        <div class="row-title">${esc(p.name)}</div>
        <div class="row-sub">${esc(p.relationship || '')}${p.company ? ` · ${esc(p.company)}` : ''}
          ${p.matters ? ` · <em>${esc(p.matters)}</em>` : ''}</div>
      </div>
      <div class="row-right">
        <span class="pill ${p.tier}">${esc(CADENCE_LABELS[p.tier] || p.tier)}</span>
        <span class="pill ${isOver ? 'over' : ''}">${since === null ? 'never' : `${since}d`}</span>
      </div>
    </div>`;
  }).join('') : `<p class="empty">No one here yet.<br>Mention someone while talking and your companion will add them — or tap Add.</p>`;
}

export async function renderPipeline() {
  const deals = await db.all('deals');
  const people = await db.all('people');
  const open = deals.filter((d) => !['won', 'lost'].includes(d.stage));
  const closed = deals.filter((d) => ['won', 'lost'].includes(d.stage));
  const total = open.reduce((s, d) => s + (Number(d.value) || 0), 0);
  const fmt = (n) => n ? `$${Number(n).toLocaleString()}` : '';

  const render = (list) => list.map((d) => {
    const who = d.personId ? people.find((p) => p.id === d.personId)?.name : null;
    return `<div class="row clickable" data-deal="${d.id}">
      <div class="row-main">
        <div class="row-title">${esc(d.title)}</div>
        <div class="row-sub">${who ? `${esc(who)} · ` : ''}${esc(d.nextStep || 'no next step')}</div>
      </div>
      <div class="row-right">
        ${d.value ? `<span class="pill">${fmt(d.value)}</span>` : ''}
        <span class="pill ${d.stage === 'won' ? 'client' : d.stage === 'lost' ? '' : 'prospect'}">${esc(d.stage)}</span>
      </div>
    </div>`;
  }).join('');

  $('#pipelineList').innerHTML = `
    ${open.length ? `<div class="panel"><div class="panel-head">
      <h3>Open — ${fmt(total) || open.length + ' deals'}</h3>
      <button class="btn btn-ghost btn-sm" data-act="add-deal">Add</button></div>
      <div class="list">${render(open)}</div></div>`
      : `<div class="panel"><div class="panel-head"><h3>Pipeline</h3>
         <button class="btn btn-ghost btn-sm" data-act="add-deal">Add</button></div>
         <p class="empty">No open deals.</p></div>`}
    ${closed.length ? `<div class="panel"><h3>Closed</h3><div class="list">${render(closed)}</div></div>` : ''}`;
}

export async function personDetail(id) {
  const p = await db.get('people', id);
  if (!p) return null;
  const since = db.daysAgo(p.lastContact);
  const notes = (p.notes || []).slice().reverse();
  const modal = $('#modal');
  $('#modalTitle').textContent = p.name;
  $('#modalBody').innerHTML = `
    <div class="list" style="margin-bottom:14px">
      <div class="row"><div class="row-main">
        <div class="row-sub">${esc(p.relationship || '—')}${p.company ? ` · ${esc(p.company)}` : ''}</div>
        <div class="row-title" style="font-size:13px;margin-top:4px">
          Last contact: ${since === null ? 'never logged' : `${since} days ago`}
          · cadence ${CADENCE[p.tier] ?? 60}d</div>
      </div><div class="row-right"><span class="pill ${p.tier}">${esc(CADENCE_LABELS[p.tier] || p.tier)}</span></div></div>
      ${p.matters ? `<div class="row"><div class="row-main">
        <div class="row-sub">What matters to them</div>
        <div class="row-title" style="font-size:14px">${esc(p.matters)}</div></div></div>` : ''}
      ${p.context ? `<div class="row"><div class="row-main">
        <div class="row-sub">Context</div>
        <div class="row-title" style="font-size:14px">${esc(p.context)}</div></div></div>` : ''}
      ${(p.email || p.phone) ? `<div class="row"><div class="row-main">
        <div class="row-sub">${esc(p.email || '')} ${esc(p.phone || '')}</div></div></div>` : ''}
    </div>
    ${notes.length ? `<h3 style="font-size:13px;margin:0 0 8px">History</h3><div class="list">
      ${notes.map((n) => `<div class="row"><div class="row-main">
        <div class="row-sub">${esc(n.at.slice(0, 10))}</div>
        <div class="row-title" style="font-size:13.5px">${esc(n.text)}</div></div></div>`).join('')}
    </div>` : ''}
    <div class="btn-row">
      <button class="btn btn-ghost btn-sm" data-act="log">Log contact</button>
      <button class="btn btn-ghost btn-sm" data-act="note">Add note</button>
      <button class="btn btn-ghost btn-sm" data-act="edit">Edit</button>
      <button class="btn btn-ghost btn-sm" data-act="brief">Ask about them</button>
      <button class="btn btn-danger btn-sm" data-act="del">Remove</button>
    </div>`;
  $('#modalOk').textContent = 'Close';
  modal.hidden = false;

  return new Promise((resolve) => {
    const close = (v) => { modal.hidden = true; resolve(v); };
    $('#modalOk').onclick = () => close(null);
    $('#modalCancel').onclick = () => close(null);
    modal.onclick = (e) => { if (e.target === modal) close(null); };
    for (const b of $$('[data-act]', $('#modalBody'))) {
      b.onclick = () => close({ act: b.dataset.act, person: p });
    }
  });
}

// ---------------------------------------------------------------------------
// JOURNAL
// ---------------------------------------------------------------------------

export async function renderJournal() {
  const insights = (await db.recent('insights', 3));
  $('#insightList').innerHTML = insights.map((i) => `
    <div class="insight">
      <div class="insight-title">${esc(i.title)}</div>
      <div class="insight-body">${esc(i.body)}</div>
      <div class="insight-conf">${esc(i.confidence || '')} confidence</div>
    </div>`).join('');

  const entries = (await db.all('journal')).sort((a, b) => b.day.localeCompare(a.day));
  $('#journalList').innerHTML = entries.length ? entries.map((e) => {
    const d = new Date(e.day + 'T12:00:00');
    return `<div class="jentry">
      <div class="jentry-head">
        <span class="jentry-day">${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</span>
        ${e.mood ? `<span class="jentry-mood">${esc(e.mood)}</span>` : ''}
      </div>
      <div class="jentry-body">${esc(e.entry)}</div>
    </div>`;
  }).join('') : `<p class="empty">No entries yet.<br>Your companion writes these about your days — tap "Write today" after you have talked a while.</p>`;
}

// ---------------------------------------------------------------------------
// SETTINGS
// ---------------------------------------------------------------------------

const DIAL_INFO = {
  warmth:      ['Reserved and useful', 'Openly warm'],
  directness:  ['Gentle, indirect', 'Says the real thing first'],
  playfulness: ['Level and plain', 'Dry humour, mischief'],
  curiosity:   ['Answers and stops', 'Asks the specific follow-up'],
  formality:   ['Texts like a friend', 'Careful and formal'],
  pushiness:   ['Never pushes', 'Holds you to your goals out loud'],
};

export function renderDials(persona, onChange) {
  const box = $('#traitDials');
  box.innerHTML = Object.keys(DIAL_INFO).map((key) => {
    const v = persona.traits[key] ?? 50;
    return `<div class="dial" data-dial="${key}">
      <div class="dial-head">
        <span class="dial-name">${key[0].toUpperCase() + key.slice(1)}</span>
        <span class="dial-val">${v}</span>
      </div>
      <input type="range" min="0" max="100" value="${v}">
      <div class="dial-desc"></div>
    </div>`;
  }).join('');

  const describe = (key, v) => {
    const [low, high] = DIAL_INFO[key];
    if (v >= 70) return high;
    if (v <= 30) return low;
    return 'Neutral — left out of the prompt entirely';
  };

  for (const d of $$('.dial', box)) {
    const key = d.dataset.dial;
    const input = $('input', d);
    const val = $('.dial-val', d);
    const desc = $('.dial-desc', d);
    const paint = () => {
      const v = Number(input.value);
      val.textContent = v;
      const active = v >= 70 || v <= 30;
      val.classList.toggle('active', active);
      desc.textContent = describe(key, v);
      desc.style.color = active ? 'var(--ink-2)' : 'var(--ink-3)';
    };
    paint();
    input.oninput = () => { paint(); onChange(key, Number(input.value)); };
  }
}

export function renderFormPicker(mount, current, onPick) {
  const forms = ['orb', 'crystal', 'wisp', 'moth'];
  mount.innerHTML = forms.map((f) =>
    `<button class="form-opt ${f === current ? 'on' : ''}" data-form="${f}">${f}</button>`).join('');
  for (const b of $$('.form-opt', mount)) {
    b.onclick = () => {
      for (const o of $$('.form-opt', mount)) o.classList.toggle('on', o === b);
      onPick(b.dataset.form);
    };
  }
}

export async function renderLatency() {
  const log = await db.getSetting('latency', []);
  const box = $('#latencyBox');
  if (!log.length) {
    box.innerHTML = '<p class="empty">No turns measured yet.</p>';
    return;
  }
  const recent = log.slice(-20);
  const avg = (k) => Math.round(
    recent.filter((r) => r[k]).reduce((s, r) => s + r[k], 0) / Math.max(1, recent.filter((r) => r[k]).length));
  const stages = [
    ['Tone router', avg('router')],
    ['Memory', avg('memory') - avg('router')],
    ['First token', avg('firstToken') - avg('memory')],
    ['Full reply', avg('total') - avg('firstToken')],
  ].filter(([, v]) => v > 0);
  const total = avg('total');
  const max = Math.max(...stages.map(([, v]) => v), 1);
  box.innerHTML = stages.map(([label, v]) => `
    <div class="lat-row">
      <span class="lat-label">${label}</span>
      <span class="lat-bar"><i style="width:${Math.round((v / max) * 100)}%"></i></span>
      <span class="lat-ms">${v}ms</span>
    </div>`).join('') +
    `<div class="lat-row" style="margin-top:4px">
      <span class="lat-label" style="color:var(--ink)">Total</span>
      <span class="lat-bar"></span>
      <span class="lat-ms" style="color:${total > 2500 ? 'var(--warn)' : 'var(--good)'}">${total}ms</span>
    </div>
    <p class="hint">Average of the last ${recent.length} turns. Past about 2.5s a conversation starts to feel like a phone tree.</p>`;
}

export async function renderMemoryStats() {
  const mems = await db.all('memories');
  $('#memCount').textContent = mems.length;
  $('#memCore').textContent = mems.filter((m) => m.core).length;
}

export async function renderMemoryBrowser() {
  const mems = (await db.all('memories')).sort((a, b) =>
    (b.core - a.core) || b.importance - a.importance || b.at.localeCompare(a.at));
  const box = $('#memBrowser');
  box.innerHTML = mems.length ? mems.slice(0, 120).map((m) => `
    <div class="row" data-mem="${m.id}">
      <div class="row-main">
        <div class="row-title" style="font-size:13.5px">${esc(m.text)}</div>
        <div class="row-sub">${esc(m.kind)} · importance ${m.importance} · ${esc(m.at.slice(0, 10))} · recalled ${m.uses || 0}×</div>
      </div>
      <div class="row-right">
        <button class="btn btn-ghost btn-sm" data-act="core">${m.core ? 'Unpin' : 'Pin'}</button>
        <button class="btn btn-ghost btn-sm" data-act="del">×</button>
      </div>
    </div>`).join('') : '<p class="empty">Nothing remembered yet.</p>';
}

export async function renderUsage() {
  const u = await db.usage();
  if (!u) return;
  const mb = (n) => (n / 1048576).toFixed(1);
  $('#usageHint').textContent = `Using ${mb(u.used)} MB of about ${mb(u.quota)} MB available to this site.`;
}

// ---------------------------------------------------------------------------
// view switching
// ---------------------------------------------------------------------------

const VIEWS = ['talk', 'today', 'people', 'journal', 'you'];

export function showView(name) {
  for (const v of VIEWS) {
    const node = $(`#view-${v}`);
    if (node) node.hidden = v !== name;
  }
  for (const b of $$('#tabs button')) b.classList.toggle('on', b.dataset.view === name);
  if (name === 'talk') scrollTranscript();
}

export { esc, PIPELINE_STAGES, CADENCE_LABELS, CADENCE, dashboard };
