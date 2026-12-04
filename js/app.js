// app.js — bootstrap and wiring.

import { APP, DEFAULT_PERSONA, PIPELINE_STAGES, CADENCE, MATCHES, PROVIDERS, DEFAULT_PROVIDER } from './config.js';
import * as db from './store.js';
import * as ui from './ui.js';
import { $, $$, toast, formModal, confirmModal } from './ui.js';
import { Character, stateForTone } from './character.js';
import { Speaker, Listener, loadVoices, getVoices, unlock, supported, standalone, keepScreenAwake } from './voice.js';
import { getPersona, savePersona } from './persona.js';
import { turn, speakFirst, writeTodaysJournal } from './brain.js';
import * as llm from './llm.js';
import { runTool, dashboard } from './tools.js';
import { consolidate, generateInsights, setCore, forget } from './memory.js';
import * as proactive from './proactive.js';

const state = {
  persona: null,
  character: null,
  speaker: new Speaker(),
  listener: new Listener(),
  speakEnabled: true,
  wakeEnabled: false,
  busy: false,
  peopleMode: 'people',
};

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

async function boot() {
  // Register before anything else. Caching the shell must not depend on the
  // user getting through onboarding — otherwise a fresh install is never
  // available offline.
  registerServiceWorker();
  await db.openDB();
  state.persona = await getPersona();
  const cfg = await llm.getConfig();
  const onboarded = await db.getSetting('onboarded', false);

  $('#boot').hidden = true;

  if (!onboarded || (!cfg.key && !cfg.proxy)) {
    startSetup();
    return;
  }
  startApp();
}

// ---------------------------------------------------------------------------
// setup
// ---------------------------------------------------------------------------

function startSetup() {
  const setup = $('#setup');
  setup.hidden = false;

  const draft = { ...DEFAULT_PERSONA };
  const preview = new Character($('#setupChar'), draft);
  preview.start();
  preview.setState('listening');

  let pool = [...MATCHES].sort(() => Math.random() - 0.5);
  let idx = -1;

  // Present a fully-formed character rather than an empty name field.
  // Portola found users relate to a companion they were introduced to far
  // better than to one they had to invent on the spot.
  const applyMatch = (m) => {
    draft.name = m.name;
    draft.species = m.species;
    draft.form = m.form;
    draft.hue = m.hue;
    draft.accent = (m.hue + 216) % 360;
    draft.wakeWord = `hey ${m.name.toLowerCase()}`;
    $('#matchName').textContent = m.name;
    $('#matchSpecies').textContent = m.species;
    $('#setupName').value = m.name;
    $('#setupHue').value = m.hue;
    ui.renderFormPicker($('#setupForms'), draft.form, (f) => {
      draft.form = f; rebuild();
    });
    rebuild();
  };

  const rebuild = () => {
    preview.setPersona(draft);
    preview.start();
    preview.setState('listening');
  };

  const nextMatch = () => { idx = (idx + 1) % pool.length; applyMatch(pool[idx]); };
  nextMatch();

  $('#reroll').onclick = () => { nextMatch(); };

  $('#setupHue').oninput = (e) => {
    draft.hue = Number(e.target.value);
    draft.accent = (draft.hue + 216) % 360;
    rebuild();
  };

  $('#setupName').oninput = (e) => {
    const n = e.target.value.trim();
    draft.name = n || pool[idx].name;
    draft.wakeWord = `hey ${draft.name.toLowerCase()}`;
    $('#matchName').textContent = draft.name;
  };

  // Which brain. Free options first — the default costs nothing.
  let providerId = DEFAULT_PROVIDER;
  const paintProviders = () => {
    $('#setupProviders').innerHTML = Object.entries(PROVIDERS).map(([id, p]) =>
      `<button class="prov-opt ${id === providerId ? 'on' : ''}" data-prov="${id}">
         <span class="prov-name">${p.label}</span>
         <span class="prov-blurb">${p.blurb}</span>
         ${p.free ? '<span class="prov-tag">free</span>' : ''}
       </button>`).join('');
    for (const b of $$('.prov-opt', $('#setupProviders'))) {
      b.onclick = () => { providerId = b.dataset.prov; paintProviders(); paintKeyHint(); };
    }
  };
  const paintKeyHint = () => {
    const p = PROVIDERS[providerId];
    $('#setupKeyHint').innerHTML =
      `Get a key at <a href="${p.keyUrl}" target="_blank" rel="noopener">${p.keyUrl.replace('https://','')}</a>. ` +
      `Stored only in this browser on this device.`;
  };
  paintProviders();
  paintKeyHint();

  $('#setupGo').onclick = async () => {
    const err = $('#setupErr');
    err.hidden = true;
    const k = $('#setupKey').value.trim();
    if (!k) { err.textContent = 'An API key is needed before it can think.'; err.hidden = false; return; }

    const btn = $('#setupGo');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    unlock();

    try {
      await llm.setProvider(providerId);
      await llm.setKey(providerId, k);
      await llm.testConnection();   // throws with the provider's own message
    } catch (e) {
      err.textContent = String(e.message || e).slice(0, 180);
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Begin';
      return;
    }

    await savePersona(draft);
    await db.setSetting('onboarded', true);
    state.persona = draft;
    preview.stop();
    setup.hidden = true;
    startApp({ firstRun: true });
  };
}

// ---------------------------------------------------------------------------
// main app
// ---------------------------------------------------------------------------

async function startApp({ firstRun = false } = {}) {
  $('#app').hidden = false;
  $('#verLabel').textContent = `v${APP.version}`;

  // character
  state.character = new Character($('#charMount'), state.persona);
  state.character.start();
  $('#charName').textContent = state.persona.name;

  // Debug handle. In the browser console: __orbit.char.setState('happy'),
  // __orbit.char.burst(20), __orbit.state.persona — handy while tuning.
  window.__orbit = { char: state.character, state, db, ui };

  // voice
  await loadVoices();
  state.speaker.setPersona(state.persona);
  state.speaker.onEnvelope = (v) => state.character.setEnvelope(v);
  state.speaker.onStart = () => setCharState('speaking');
  state.speaker.onEnd = () => {
    setCharState('idle');
    // Hand the mic straight back if wake word is on — feels conversational.
    if (state.wakeEnabled) state.listener.startWake(state.persona.wakeWord);
  };

  wireListener();
  wireTabs();
  wireTalk();
  wireToday();
  wirePeople();
  wireJournal();
  await wireSettings();

  await ui.renderTranscript();
  ui.showView('talk');

  // First words, or the day's ritual.
  if (firstRun) {
    await companionSpeaks(() => speakFirst('firstRun'));
  } else {
    runRituals();
  }

  // Housekeeping in the background; never blocks the UI.
  proactive.housekeeping().then((out) => {
    if (out.insights?.length) toast(`${out.insights.length} new pattern${out.insights.length > 1 ? 's' : ''} in Journal`);
  }).catch(() => {});

  proactive.scheduleLocalReminders();

  // Re-check rituals when the app comes back to the foreground.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) runRituals();
  });

  setInterval(runRituals, 20 * 60 * 1000);
}

function setCharState(s) {
  state.character?.setState(s);
  const labels = {
    idle: 'here', listening: 'listening', thinking: 'thinking',
    speaking: 'talking', happy: 'glad', concerned: 'with you', asleep: 'resting',
  };
  $('#charStateLabel').textContent = labels[s] || '';
}

async function runRituals() {
  if (state.busy) return;
  try {
    const r = await proactive.checkRituals();
    if (r?.text) {
      ui.addBubble('assistant', r.text);
      if (state.speakEnabled) state.speaker.speak(r.text);
      ui.showView('talk');
    }
  } catch (e) { console.warn('[rituals]', e); }
}

/** Wrap a "companion speaks first" call with character + voice. */
async function companionSpeaks(fn) {
  state.busy = true;
  setCharState('thinking');
  try {
    const text = await fn();
    if (text) {
      ui.addBubble('assistant', text);
      if (state.speakEnabled) state.speaker.speak(text);
      else setCharState('idle');
    } else setCharState('idle');
  } catch (e) {
    ui.addBubble('assistant', `(${String(e.message || e).slice(0, 160)})`, 'err');
    setCharState('idle');
  } finally {
    state.busy = false;
  }
}

// ---------------------------------------------------------------------------
// listening
// ---------------------------------------------------------------------------

function wireListener() {
  const L = state.listener;
  L.wakeWord = state.persona.wakeWord;

  L.onStateChange = (s) => {
    if (s === 'listening') { setCharState('listening'); $('#micBtn').classList.add('live'); }
    else { $('#micBtn').classList.remove('live'); if (!state.busy && !state.speaker.speaking) setCharState('idle'); }
    $('#wakeLabel').textContent = state.wakeEnabled
      ? (s === 'listening' ? 'Listening…' : `Waiting for "${state.persona.wakeWord}"`)
      : 'Wake word off';
  };

  L.onSpeechStart = () => {
    // Barge-in: if it's talking and you start, it stops.
    if (state.speaker.speaking) state.speaker.cancel();
  };

  L.onWake = (trailing) => {
    state.speaker.cancel();
    if (trailing && trailing.length > 2) {
      // They said the wake word and the request in one breath.
      send(trailing);
    } else {
      L.startTurn();
    }
  };

  L.onPartial = (text) => { $('#partial').textContent = text; };

  L.onFinal = (text) => {
    $('#partial').textContent = '';
    if (text) send(text);
    else if (state.wakeEnabled) L.startWake(state.persona.wakeWord);
  };

  L.onError = (err) => {
    if (err === 'mic-denied') {
      state.wakeEnabled = false;
      $('#wakeToggle').setAttribute('aria-pressed', 'false');
      toast('Microphone access was blocked. Allow it in your browser settings to use voice.');
    }
  };
}

// ---------------------------------------------------------------------------
// talk view
// ---------------------------------------------------------------------------

function wireTalk() {
  const mic = $('#micBtn');
  const input = $('#textInput');

  // Tap the mic for one turn. (Hold-to-talk feels worse on mobile than a
  // tap that ends on silence, which the recognizer handles for us.)
  mic.onclick = () => {
    unlock();
    if (!supported.recognition) {
      toast('This browser has no speech recognition. Typing still works.');
      return;
    }
    if (mic.classList.contains('live')) { state.listener.stop(); return; }
    state.speaker.cancel();
    state.listener.startTurn();
  };

  $('#sendBtn').onclick = () => {
    const t = input.value.trim();
    if (t) { input.value = ''; send(t); }
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#sendBtn').click(); }
  };
  input.onfocus = () => unlock();

  $('#wakeToggle').onclick = async () => {
    unlock();
    if (!supported.recognition) {
      // iOS has shipped speech recognition in Safari since 14.5, but support
      // inside an installed home-screen app is inconsistent. Say so plainly
      // instead of leaving a dead button.
      toast(standalone
        ? 'This iPhone build has no speech recognition in the installed app. Open the same link in Safari to use voice.'
        : 'This browser has no speech recognition. Typing still works.');
      return;
    }
    state.wakeEnabled = !state.wakeEnabled;
    $('#wakeToggle').setAttribute('aria-pressed', String(state.wakeEnabled));

    if (state.wakeEnabled) {
      state.listener.startWake(state.persona.wakeWord);
      $('#wakeLabel').textContent = `Waiting for "${state.persona.wakeWord}"`;
      // Nothing can listen in the background on a phone, so at least stop the
      // screen going to sleep while it is meant to be listening.
      window.__orbitWantsWakeLock = true;
      const held = await keepScreenAwake(true);
      toast(held
        ? `Say "${state.persona.wakeWord}". Screen will stay on while listening.`
        : `Say "${state.persona.wakeWord}". Works while the app is open.`);
    } else {
      state.listener.stop();
      window.__orbitWantsWakeLock = false;
      keepScreenAwake(false);
      $('#wakeLabel').textContent = 'Wake word off';
    }
  };

  $('#speakToggle').onclick = () => {
    state.speakEnabled = !state.speakEnabled;
    $('#speakToggle').setAttribute('aria-pressed', String(state.speakEnabled));
    $('#speakLabel').textContent = state.speakEnabled ? 'Voice on' : 'Voice off';
    if (!state.speakEnabled) state.speaker.cancel();
  };
}

/** One full turn: user text in, streamed reply out. */
async function send(text) {
  if (state.busy) { toast('One moment…'); return; }
  state.busy = true;
  state.listener.stop();
  state.speaker.cancel();

  ui.addBubble('user', text);
  setCharState('thinking');

  let bubble = null;
  let toolNote = null;

  try {
    await turn(text, {
      onTone: (tone) => {
        if (tone === 'crisis' || tone === 'heavy') setCharState('concerned');
      },
      onToolStart: (name) => {
        const pretty = {
          save_memory: 'remembering', add_person: 'adding them', update_person: 'updating',
          list_people: 'checking your people', add_task: 'noting that', complete_task: 'ticking it off',
          list_tasks: 'checking your tasks', add_habit: 'tracking that', log_habit: 'logging it',
          add_goal: 'noting the goal', add_deal: 'adding to pipeline', update_deal: 'moving the deal',
          write_journal: 'writing it down', get_dashboard: 'looking at your week',
        }[name] || name;
        toolNote = ui.addBubble('', pretty + '…', 'tool');
      },
      onToolDone: () => { toolNote?.remove(); toolNote = null; },
      onDelta: (chunk) => {
        if (!bubble) {
          bubble = ui.addBubble('assistant', '');
          setCharState('speaking');
        }
        bubble.textContent += chunk;
        ui.scrollTranscript();
      },
      onDone: (full, meta) => {
        toolNote?.remove();
        if (!bubble && full) bubble = ui.addBubble('assistant', full);
        if (meta.tone === 'celebratory') state.character.setState('happy');
        if (state.speakEnabled && full) state.speaker.speak(full);
        else {
          setCharState(meta.tone === 'celebratory' ? 'happy' : 'idle');
          setTimeout(() => { if (!state.busy) setCharState('idle'); }, 2600);
          if (state.wakeEnabled) state.listener.startWake(state.persona.wakeWord);
        }
      },
      onMemories: (saved) => {
        if (saved.length) ui.renderMemoryStats().catch(() => {});
      },
    });
  } catch (e) {
    toolNote?.remove();
    ui.addBubble('', String(e.message || e).slice(0, 220), 'err');
    setCharState('idle');
  } finally {
    state.busy = false;
    // Views that may have changed behind the scenes.
    ui.renderToday().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// tabs
// ---------------------------------------------------------------------------

function wireTabs() {
  for (const b of $$('#tabs button')) {
    b.onclick = async () => {
      const v = b.dataset.view;
      ui.showView(v);
      if (v === 'today') await ui.renderToday();
      if (v === 'people') { state.peopleMode === 'people' ? await ui.renderPeople($('#peopleSearch').value) : await ui.renderPipeline(); }
      if (v === 'journal') await ui.renderJournal();
      if (v === 'you') { await ui.renderMemoryStats(); await ui.renderLatency(); await ui.renderUsage(); }
    };
  }
}

// ---------------------------------------------------------------------------
// today view
// ---------------------------------------------------------------------------

function wireToday() {
  $('#todayScroll').addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;

    // proactive cards
    const card = e.target.closest('.card');
    if (card && act === 'logged') {
      const p = await db.get('people', Number(card.dataset.person));
      if (p) {
        await runTool('update_person', { name: p.name, logContact: true });
        toast(`Logged contact with ${p.name}`);
        await ui.renderToday();
      }
      return;
    }
    if (card && act === 'ask') {
      const p = await db.get('people', Number(card.dataset.person));
      ui.showView('talk');
      if (p) send(`Help me reach out to ${p.name}. What should I say?`);
      return;
    }

    const taskRow = e.target.closest('[data-task]');
    if (taskRow && act === 'done') {
      const t = await db.get('tasks', Number(taskRow.dataset.task));
      if (t) { t.done = 1; t.doneAt = new Date().toISOString(); await db.put('tasks', t); }
      await ui.renderToday();
      return;
    }

    const habitRow = e.target.closest('[data-habit]');
    if (habitRow && act === 'tick') {
      const h = await db.get('habits', Number(habitRow.dataset.habit));
      if (h) {
        const today = db.todayKey();
        const existing = (await db.byIndex('checkins', 'habitId', h.id)).find((c) => c.day === today);
        if (existing) await db.del('checkins', existing.id);
        else await db.add('checkins', { habitId: h.id, day: today, skipped: false, at: new Date().toISOString() });
      }
      await ui.renderToday();
      return;
    }

    const goalRow = e.target.closest('[data-goal]');
    if (goalRow && act === 'goal-done') {
      const g = await db.get('goals', Number(goalRow.dataset.goal));
      if (g) { g.status = 'done'; g.doneAt = new Date().toISOString(); await db.put('goals', g); toast('Goal closed out.'); }
      await ui.renderToday();
      return;
    }
  });

  $('#addTaskBtn').onclick = async () => {
    const v = await formModal('New task', [
      { name: 'title', label: 'What needs doing' },
      { name: 'due', label: 'Due date', placeholder: 'YYYY-MM-DD' },
      { name: 'priority', label: 'Priority', type: 'select', value: 'normal', options: ['low', 'normal', 'high'] },
      { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
    ]);
    if (v?.title) { await runTool('add_task', v); await ui.renderToday(); }
  };

  $('#addHabitBtn').onclick = async () => {
    const v = await formModal('New habit', [
      { name: 'name', label: 'Habit' },
      { name: 'cadence', label: 'How often', type: 'select', value: 'daily', options: ['daily', 'weekdays', 'weekly'] },
      { name: 'why', label: 'Why it matters to you', type: 'textarea', rows: 2,
        hint: 'Read back to you on the days you do not feel like it.' },
    ]);
    if (v?.name) { await runTool('add_habit', v); await ui.renderToday(); }
  };

  $('#addGoalBtn').onclick = async () => {
    const v = await formModal('New goal', [
      { name: 'title', label: 'Goal' },
      { name: 'why', label: 'Why', type: 'textarea', rows: 2 },
      { name: 'target', label: 'By when', placeholder: 'YYYY-MM-DD or "spring"' },
      { name: 'measure', label: 'How you will know it happened' },
    ]);
    if (v?.title) { await runTool('add_goal', v); await ui.renderToday(); }
  };
}

// ---------------------------------------------------------------------------
// people view
// ---------------------------------------------------------------------------

function wirePeople() {
  for (const b of $$('#peopleSeg button')) {
    b.onclick = async () => {
      state.peopleMode = b.dataset.mode;
      for (const x of $$('#peopleSeg button')) x.classList.toggle('on', x === b);
      $('#peopleList').hidden = state.peopleMode !== 'people';
      $('#pipelineList').hidden = state.peopleMode !== 'pipeline';
      $('.search-row').style.display = state.peopleMode === 'people' ? '' : 'none';
      if (state.peopleMode === 'people') await ui.renderPeople($('#peopleSearch').value);
      else await ui.renderPipeline();
    };
  }

  let searchTimer;
  $('#peopleSearch').oninput = (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => ui.renderPeople(e.target.value), 180);
  };

  $('#addPersonBtn').onclick = async () => {
    const v = await formModal('Add person', [
      { name: 'name', label: 'Name' },
      { name: 'tier', label: 'How close', type: 'select', value: 'regular',
        options: Object.keys(CADENCE).map((k) => ({ value: k, label: `${ui.CADENCE_LABELS[k]} — every ${CADENCE[k]}d` })) },
      { name: 'relationship', label: 'Relationship', placeholder: 'sister, client, former manager' },
      { name: 'company', label: 'Company' },
      { name: 'matters', label: 'What matters to them', type: 'textarea', rows: 2,
        hint: 'Your companion uses this to suggest what to actually talk about.' },
      { name: 'context', label: 'Context / history', type: 'textarea', rows: 2 },
      { name: 'email', label: 'Email' },
      { name: 'phone', label: 'Phone' },
    ]);
    if (v?.name) { await runTool('add_person', v); await ui.renderPeople($('#peopleSearch').value); }
  };

  $('#peopleScroll').addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="add-deal"]')) {
      const people = await db.all('people');
      const v = await formModal('New deal', [
        { name: 'title', label: 'Deal' },
        { name: 'personName', label: 'Contact', type: 'select', value: '',
          options: [{ value: '', label: '—' }, ...people.map((p) => ({ value: p.name, label: p.name }))] },
        { name: 'value', label: 'Value', type: 'text', placeholder: '5000' },
        { name: 'stage', label: 'Stage', type: 'select', value: 'lead', options: PIPELINE_STAGES },
        { name: 'nextStep', label: 'Next step' },
      ]);
      if (v?.title) { await runTool('add_deal', { ...v, value: Number(v.value) || 0 }); await ui.renderPipeline(); }
      return;
    }

    const dealRow = e.target.closest('[data-deal]');
    if (dealRow) {
      const d = await db.get('deals', Number(dealRow.dataset.deal));
      if (!d) return;
      const v = await formModal(d.title, [
        { name: 'stage', label: 'Stage', type: 'select', value: d.stage, options: PIPELINE_STAGES },
        { name: 'value', label: 'Value', value: d.value || '' },
        { name: 'nextStep', label: 'Next step', value: d.nextStep || '' },
        { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, value: d.notes || '' },
      ]);
      if (v) { await runTool('update_deal', { title: d.title, ...v, value: Number(v.value) || 0 }); await ui.renderPipeline(); }
      return;
    }

    const row = e.target.closest('[data-person]');
    if (!row) return;
    const result = await ui.personDetail(Number(row.dataset.person));
    if (!result) return;
    const p = result.person;

    if (result.act === 'log') {
      const v = await formModal(`Log contact with ${p.name}`, [
        { name: 'note', label: 'What happened', type: 'textarea', rows: 3 },
      ], 'Log');
      if (v) { await runTool('update_person', { name: p.name, logContact: true, note: v.note }); toast('Logged.'); }
    } else if (result.act === 'note') {
      const v = await formModal(`Note about ${p.name}`, [
        { name: 'note', label: 'Note', type: 'textarea', rows: 3 },
      ], 'Add');
      if (v?.note) await runTool('update_person', { name: p.name, note: v.note });
    } else if (result.act === 'edit') {
      const v = await formModal(`Edit ${p.name}`, [
        { name: 'tier', label: 'How close', type: 'select', value: p.tier,
          options: Object.keys(CADENCE).map((k) => ({ value: k, label: `${ui.CADENCE_LABELS[k]} — every ${CADENCE[k]}d` })) },
        { name: 'relationship', label: 'Relationship', value: p.relationship || '' },
        { name: 'company', label: 'Company', value: p.company || '' },
        { name: 'matters', label: 'What matters to them', type: 'textarea', rows: 2, value: p.matters || '' },
        { name: 'context', label: 'Context', type: 'textarea', rows: 2, value: p.context || '' },
        { name: 'email', label: 'Email', value: p.email || '' },
        { name: 'phone', label: 'Phone', value: p.phone || '' },
      ]);
      if (v) await runTool('update_person', { name: p.name, ...v });
    } else if (result.act === 'brief') {
      ui.showView('talk');
      send(`Tell me what I should know before I talk to ${p.name}, and suggest how to open.`);
      return;
    } else if (result.act === 'del') {
      if (await confirmModal('Remove person', `Remove ${p.name} and their history? This cannot be undone.`, 'Remove')) {
        await db.del('people', p.id);
        toast(`${p.name} removed.`);
      }
    }
    await ui.renderPeople($('#peopleSearch').value);
  });
}

// ---------------------------------------------------------------------------
// journal
// ---------------------------------------------------------------------------

function wireJournal() {
  $('#writeJournalBtn').onclick = async () => {
    const btn = $('#writeJournalBtn');
    btn.disabled = true; btn.textContent = 'Writing…';
    try {
      const entry = await writeTodaysJournal();
      if (entry) { await ui.renderJournal(); toast('Entry written.'); }
      else toast('Talk a little first — there is nothing to write about yet.');
    } catch (e) {
      toast(String(e.message || e).slice(0, 120));
    } finally {
      btn.disabled = false; btn.textContent = 'Write today';
    }
  };
}

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------

async function wireSettings() {
  const p = state.persona;

  const apply = async (patch) => {
    Object.assign(state.persona, patch);
    await savePersona(state.persona);
    state.speaker.setPersona(state.persona);
    state.listener.wakeWord = state.persona.wakeWord;
    $('#charName').textContent = state.persona.name;
  };

  const rebuild = () => {
    state.character.setPersona(state.persona);
    state.character.start();
    setCharState('idle');
  };

  $('#sName').value = p.name;
  $('#sName').onchange = async (e) => {
    const n = e.target.value.trim() || 'Vesper';
    await apply({ name: n });
    toast(`Now called ${n}.`);
  };

  $('#sSpecies').value = p.species;
  $('#sSpecies').onchange = (e) => apply({ species: e.target.value });

  ui.renderFormPicker($('#sForms'), p.form, async (f) => { await apply({ form: f }); rebuild(); });

  $('#sHue').value = p.hue;
  $('#sHue').oninput = async (e) => { await apply({ hue: Number(e.target.value) }); rebuild(); };
  $('#sAccent').value = p.accent;
  $('#sAccent').oninput = async (e) => { await apply({ accent: Number(e.target.value) }); rebuild(); };

  ui.renderDials(p, async (key, v) => {
    state.persona.traits[key] = v;
    await savePersona(state.persona);
  });

  $('#sLore').value = p.lore;
  $('#sLore').onchange = (e) => apply({ lore: e.target.value });
  $('#sGuardrails').value = p.guardrails;
  $('#sGuardrails').onchange = (e) => apply({ guardrails: e.target.value });

  // voice
  const sel = $('#sVoice');
  const voices = getVoices();
  sel.innerHTML = `<option value="">Device default</option>` + voices
    .filter((v) => /^en/i.test(v.lang))
    .map((v) => `<option value="${v.voiceURI}"${v.voiceURI === p.voiceURI ? ' selected' : ''}>${v.name} (${v.lang})</option>`)
    .join('');
  sel.onchange = (e) => apply({ voiceURI: e.target.value });

  $('#sRate').value = p.rate; $('#sRate').onchange = (e) => apply({ rate: Number(e.target.value) });
  $('#sPitch').value = p.pitch; $('#sPitch').onchange = (e) => apply({ pitch: Number(e.target.value) });
  $('#sWake').value = p.wakeWord;
  $('#sWake').onchange = (e) => apply({ wakeWord: e.target.value.toLowerCase().trim() });

  $('#testVoiceBtn').onclick = () => {
    unlock();
    state.speaker.setPersona(state.persona);
    state.speaker.speak(`I'm ${state.persona.name}. This is how I sound.`);
  };

  // rituals
  $('#enMorning').checked = await db.getSetting('enable:morning', true);
  $('#enMorning').onchange = (e) => db.setSetting('enable:morning', e.target.checked);
  $('#enEvening').checked = await db.getSetting('enable:evening', true);
  $('#enEvening').onchange = (e) => db.setSetting('enable:evening', e.target.checked);

  const notifState = () => {
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    $('#notifHint').textContent = {
      granted: 'Notifications on. They fire while the app is in memory; a fully reliable version needs a push server.',
      denied: 'Notifications are blocked in your browser settings.',
      default: 'Not enabled yet.',
      unsupported: 'This browser does not support notifications.',
    }[perm];
    $('#notifBtn').disabled = perm === 'granted' || perm === 'unsupported';
  };
  notifState();
  $('#notifBtn').onclick = async () => { await proactive.askNotificationPermission(); notifState(); };

  // memory
  $('#consolidateBtn').onclick = async () => {
    const b = $('#consolidateBtn'); b.disabled = true; b.textContent = 'Working…';
    try {
      const r = await consolidate({ force: true });
      toast(r.skipped ? (r.reason || 'Nothing to do yet.')
        : `Merged ${r.merged || 0}, dropped ${r.dropped || 0}, pinned ${r.promoted || 0}.`);
      await ui.renderMemoryStats();
      if (!$('#memBrowser').hidden) await ui.renderMemoryBrowser();
    } catch (e) { toast(String(e.message || e).slice(0, 120)); }
    finally { b.disabled = false; b.textContent = 'Consolidate now'; }
  };

  $('#insightBtn').onclick = async () => {
    const b = $('#insightBtn'); b.disabled = true; b.textContent = 'Looking…';
    try {
      const got = await generateInsights();
      toast(got.length ? `${got.length} pattern${got.length > 1 ? 's' : ''} added to Journal.`
        : 'Not enough to go on yet. Keep talking.');
    } catch (e) { toast(String(e.message || e).slice(0, 120)); }
    finally { b.disabled = false; b.textContent = 'Find patterns'; }
  };

  $('#browseMemBtn').onclick = async () => {
    const box = $('#memBrowser');
    box.hidden = !box.hidden;
    $('#browseMemBtn').textContent = box.hidden ? 'Browse' : 'Hide';
    if (!box.hidden) await ui.renderMemoryBrowser();
  };

  $('#memBrowser').addEventListener('click', async (e) => {
    const row = e.target.closest('[data-mem]');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!row || !act) return;
    const id = Number(row.dataset.mem);
    if (act === 'core') {
      const m = await db.get('memories', id);
      await setCore(id, !m.core);
    } else if (act === 'del') {
      await forget(id);
    }
    await ui.renderMemoryBrowser();
    await ui.renderMemoryStats();
  });

  // connection
  const paintConn = async () => {
    const cfg = await llm.getConfig();
    $('#sProvider').innerHTML = Object.entries(PROVIDERS).map(([id, prov]) =>
      `<option value="${id}"${id === cfg.id ? ' selected' : ''}>${prov.label}${prov.free ? ' — free' : ''}</option>`).join('');
    $('#sProviderHint').textContent = cfg.def.blurb;
    $('#sKey').value = cfg.key ? '••••••••••••' : '';
    $('#sKeyHint').innerHTML = `Get a key at <a href="${cfg.def.keyUrl}" target="_blank" rel="noopener">${cfg.def.keyUrl.replace('https://','')}</a>.`;
    $('#mUtility').value = cfg.models.utility || '';
    $('#mMain').value = cfg.models.main || '';
    $('#mDeep').value = cfg.models.deep || '';
    $('#sProxy').value = cfg.proxy || '';
  };
  await paintConn();

  $('#sProvider').onchange = async (e) => {
    await llm.setProvider(e.target.value);
    await paintConn();
    $('#keyStatus').textContent = '';
    toast(`Switched to ${PROVIDERS[e.target.value].label}.`);
  };

  $('#sKey').onchange = async (e) => {
    const v = e.target.value.trim();
    if (!v || v.startsWith('•')) return;
    const cfg = await llm.getConfig();
    await llm.setKey(cfg.id, v);
    await paintConn();
    toast('Key saved.');
  };

  const saveModels = async () => {
    const cfg = await llm.getConfig();
    await llm.setModels(cfg.id, {
      utility: $('#mUtility').value.trim() || cfg.def.models.utility,
      main: $('#mMain').value.trim() || cfg.def.models.main,
      deep: $('#mDeep').value.trim() || cfg.def.models.deep,
    });
  };
  for (const id of ['#mUtility', '#mMain', '#mDeep']) $(id).onchange = saveModels;

  $('#sProxy').onchange = (e) => llm.setProxy(e.target.value.trim());

  $('#testKeyBtn').onclick = async () => {
    $('#keyStatus').textContent = 'Testing…';
    try {
      const r = await llm.testConnection();
      $('#keyStatus').textContent = r.sample
        ? `Connected. It replied: "${r.sample}"`
        : 'Connected.';
    } catch (e) {
      $('#keyStatus').textContent = String(e.message || e).slice(0, 220);
    }
  };

  // Model ids drift. Ask the provider what this key can actually use rather
  // than trusting a hard-coded list forever.
  $('#loadModelsBtn').onclick = async () => {
    const b = $('#loadModelsBtn'); b.disabled = true; b.textContent = 'Loading…';
    try {
      const ids = await llm.listModels();
      $('#modelList').innerHTML = ids.map((m) => `<option value="${m}"></option>`).join('');
      $('#keyStatus').textContent = ids.length
        ? `${ids.length} models available. Tap a model field to pick one.`
        : 'This provider does not list models.';
    } catch (e) {
      $('#keyStatus').textContent = String(e.message || e).slice(0, 220);
    } finally { b.disabled = false; b.textContent = 'Load models'; }
  };

  // data
  $('#exportBtn').onclick = async () => {
    const data = await db.exportAll();
    delete data.settings; // keeps the API key out of the file
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `orbit-${db.todayKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };

  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!await confirmModal('Import', 'This replaces the matching data already here. Continue?', 'Import')) return;
      await db.importAll(data);
      toast('Imported.');
      await ui.renderToday(); await ui.renderJournal(); await ui.renderMemoryStats();
    } catch (err) { toast('That file could not be read.'); }
    e.target.value = '';
  };

  $('#wipeBtn').onclick = async () => {
    if (!await confirmModal('Erase everything',
      'Every memory, person, task and journal entry on this device will be deleted. There is no copy anywhere else.', 'Erase')) return;
    for (const s of ['messages', 'memories', 'people', 'touches', 'deals', 'tasks', 'habits', 'checkins', 'goals', 'journal', 'insights']) {
      await db.clear(s);
    }
    toast('Erased.');
    await ui.renderTranscript(); await ui.renderToday(); await ui.renderJournal(); await ui.renderMemoryStats();
  };
}

// ---------------------------------------------------------------------------
// service worker
// ---------------------------------------------------------------------------

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sw]', e));
}

// Unlock speech synthesis on the very first touch anywhere.
['pointerdown', 'keydown'].forEach((ev) =>
  window.addEventListener(ev, () => unlock(), { once: true }));

boot().catch((e) => {
  console.error(e);
  $('#boot').hidden = false;
  $('.boot-text').textContent = 'Something went wrong: ' + (e.message || e);
});
