# Orbit

A private AI companion that lives on your phone. It remembers your life, tracks the people in it, and speaks first when it has something to say.

Built as a static web app — no build step, no backend, no account. Everything you tell it stays in your browser's own database. It talks to Claude and nothing else.

---

## Just want to try it right now

Double-click **`orbit.html`**. That's the entire app folded into one file — no server, no install,
nothing to set up. It works offline, stores everything in your browser, and you can open it straight
from your Downloads folder.

Use that file to play with it and decide what you want changed. The folder next to it is the same app
split into readable modules, which is what you put on the web for your phone.

> Safari blocks browser storage on `file://` URLs. Use Chrome for the single file — or run
> `python3 -m http.server 8000` in this folder and open `http://localhost:8000` in any browser.

After editing anything in `js/` or `css/`, rebuild the single file with:

```bash
python3 build-single.py
```

---

## Get it running

### 1. Get a free key (2 minutes, no credit card)

Orbit talks to four providers. Three are free. The default is **Groq** — 1,000 messages a day,
tool calling, no card:

1. Go to [console.groq.com/keys](https://console.groq.com/keys)
2. Sign in with Google or GitHub
3. Create an API key and copy it

Paste it on Orbit's first screen. That's the whole cost: nothing.

| Provider | Free? | Limits |
|---|---|---|
| **Groq** (default) | Free, no card | 30/min, 1,000/day |
| Google Gemini | Free, no card | Daily cap unpublished, resets midnight Pacific |
| OpenRouter | Free, no card | 20/min, ~50/day |
| Anthropic (Claude) | Paid | Best quality, roughly $3–15/month |

All four are called straight from your browser — verified on 2026-12-04 that each one sends the CORS
headers a static page needs. There is no server anywhere in this project.

Free models are noticeably weaker than Claude at chained tool use, which is what an assistant does all
day. Expect it to occasionally forget to log something. **Settings → Connection** switches provider at
any time without losing a single memory, so start free and decide for yourself.

### 2. Put it on the web

The empty repository already exists at
[github.com/tariquebarron-spec/orbit](https://github.com/tariquebarron-spec/orbit). This folder is a
complete, ready-to-push project. Open Terminal on your Mac and run:

```bash
bash ~/Downloads/orbit/push.sh
```

That commits everything, pushes, and turns on GitHub Pages. Git will ask you to sign in to GitHub the
first time — that sign-in is the one step that has to be you.

Your app appears at `https://tariquebarron-spec.github.io/orbit/` within a minute or two.

> Keep the repo **public** — Pages on private repos needs a paid plan. Nothing sensitive is in the
> code: your API key and all your data live only in your phone's browser, never in the repo.

### 3. Install it on your phone

Open the URL on your phone, then:

- **iPhone** — Share → *Add to Home Screen*. Must be Safari; Chrome on iOS can't install PWAs.
- **Android** — Chrome menu → *Install app*.

It gets its own icon and opens full screen with no browser chrome. Paste your API key on the setup screen once, name your companion, and start.

### Running it locally first

ES modules need a real server; opening `index.html` from the filesystem won't work.

```bash
python3 -m http.server 8000
# then visit http://localhost:8000
```

---

## What it does

**Talk** — Voice or text. An animated companion whose expression tracks the emotional weight of what you're saying. Tap the mic for one turn, or switch on the wake word and just say its name.

**Today** — Tasks, habits with streaks, goals. Plus cards for whoever you're overdue with and whichever streak is about to break.

**People** — A relationship CRM. Each person has a closeness tier that sets a contact cadence; fall behind and they surface. Separate pipeline view for clients, deals and stages. Your companion adds people itself when you mention them.

**Journal** — Written by your companion, in its own voice, about your day. Not a transcript — what it noticed. Plus *insights*: patterns it finds across weeks of memories.

**You** — Where you rebuild its personality, voice, appearance and rules.

---

## How it works

Worth reading if you're going to change it. The architecture follows the approach Tolan's engineering team described publicly, because the problems are the same ones.

### One turn, end to end

```
you speak
   ↓
tone router        a cheap model classifies emotional stakes in ~8 tokens
   ↓               (crisis / heavy / celebratory / reflective / logistical / casual)
model routing      stakes decide the model, not cost
   ↓
memory retrieval   every stored memory is scored; the best ~14 are injected
   ↓
prompt assembly    persona card → rules → memories → live state → tone guidance
   ↓
stream + tools     the model can create people, tasks, habits, memories mid-reply
   ↓
extraction         a second cheap call pulls durable facts out, in the background
```

### Memory, in three layers

1. **Core** — a handful of identity-level facts, in context on every single turn.
2. **Memories** — everything else, scored per turn on keyword overlap, importance, recency and how often it's been recalled before.
3. **Live tail** — the last dozen raw conversation turns.

Consolidation runs when you open the app and it's been about a day: duplicates merge, contradictions resolve in favour of the newer memory, noise gets dropped, identity-level facts get promoted to core. Without this, a memory store degrades into sludge within a few weeks.

### Files

| File | What lives there |
|---|---|
| `js/config.js` | Providers, models, tuning weights, cadences, defaults. Start here. |
| `js/store.js` | IndexedDB. Every table and the export/import. |
| `js/llm.js` | All four providers behind one interface. Streaming, tool calls, format translation. |
| `js/brain.js` | One turn: routing, context assembly, the tool loop. |
| `js/memory.js` | Extraction, retrieval scoring, consolidation, insights. |
| `js/persona.js` | Turns trait dials into language the model actually follows. |
| `js/tools.js` | Everything the companion can *do*. Add tools here. |
| `js/character.js` | The animated body. State machine + procedural motion. |
| `js/voice.js` | Speech recognition, wake word, synthesis, barge-in. |
| `js/proactive.js` | Rituals, nudges, notifications, housekeeping. |
| `js/ui.js` / `js/app.js` | Rendering and wiring. |

---

## Making it yours

### Personality

**You → Their story** is the biggest lever by far. It's the voice bible — rewrite it entirely and you get a different character. The trait dials below it only matter at the extremes: anything between 31 and 69 is deliberately left out of the prompt, because a system prompt full of hedged middle values dilutes the parts that matter.

**Hard rules** are applied on every turn and the dials never override them. Keep the crisis handling in there.

### Giving it a new ability

Two edits in `js/tools.js`:

```js
// 1. Describe it
{
  name: 'log_expense',
  description: 'Record money the user spent. Use when they mention a purchase.',
  input_schema: {
    type: 'object',
    properties: {
      amount:   { type: 'number' },
      category: { type: 'string' },
      note:     { type: 'string' },
    },
    required: ['amount'],
  },
}

// 2. Implement it
async log_expense(input) {
  await db.add('expenses', { ...input, at: new Date().toISOString() });
  return { ok: true, logged: input.amount };
}
```

Add `expenses` to the `SCHEMA` object in `js/store.js` and bump `DB_VERSION`. The companion will start using it on the next message — no other wiring.

### Models and cost

`js/config.js` → `PROVIDERS`. Each provider defines three tiers: `utility` for routing, memory
extraction and journalling; `main` for everyday conversation; `deep` for crisis turns and your first
days together. Tolan's rule, which this follows: **stakes decide the model, not cost.**

Model ids drift constantly on free tiers. Rather than trusting the defaults forever, **Settings →
Connection → Load models** asks your provider what your key can actually use right now and fills the
dropdowns from the live answer.

On Groq, everything is free until you hit 1,000 messages in a day. On Anthropic it runs about
$3–15/month with daily use.

The **Latency** panel in Settings breaks each turn down by stage. Watch it. Tolan's team found their
response time drifting from 2.0s to 2.5s hurt essentially every product metric, and users noticed
without being able to say why.

---

## Honest limits

**The wake word only works while the app is open and the screen is on.** Browsers can't listen in the background — that's a platform rule, not a gap in the code. Real always-on listening needs a native app. What you get here is: open it, say the word, talk. For most of a day that's enough.

**Your API key sits in this browser's storage.** It's your device and your key, and it's only ever sent to the provider you chose. But it is on the device. If that bothers you, put a serverless function in front: deploy one that forwards to the Anthropic API with the key in an environment variable, then set **Settings → Proxy URL** and clear the key field. The app handles the rest.

**iOS Safari restarts speech recognition every few seconds.** The wake-word listener is a restart loop working around that. It's reliable enough in a quiet room and poor in a loud one.

**Notifications fire while the app is in memory.** Genuinely reliable push needs a push server and a cron job. The hook for that is marked in `js/proactive.js`.

**There is exactly one copy of your data.** It's in this browser, on this device. Clear your site data and it's gone. **Settings → Export JSON** regularly.

---

## Privacy

No analytics, no telemetry, no account, no server of ours. The only outbound request the app makes is to the Anthropic API, carrying the context of your conversation — persona, relevant memories, your current state, recent messages. Everything else stays in IndexedDB on your device.

The export deliberately omits your API key so you can share or back up a dump safely.
