// config.js — every tunable in one place. Edit freely; this is your app.

export const APP = {
  name: 'Orbit',
  version: '1.1.0',
  // Bump this to force the service worker to drop its cache.
  cacheName: 'orbit-v1-2',
};

// ---------------------------------------------------------------------------
// Providers.
//
// The app speaks to any of these. Groq is the default because it is genuinely
// free — 1,000 requests a day, no credit card — it supports tool calling, and
// (verified from a browser on 2026-12-04) it sends permissive CORS headers, so
// a static page can call it with no server in between.
//
// Model ids drift. Rather than trusting the ones below forever, Settings has a
// "Load models" button that asks the provider what your key can actually use.
// ---------------------------------------------------------------------------
export const PROVIDERS = {
  groq: {
    label: 'Groq',
    format: 'openai',
    free: true,
    base: 'https://api.groq.com/openai/v1/chat/completions',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    keyUrl: 'https://console.groq.com/keys',
    blurb: 'Free, no credit card. 1,000 messages a day.',
    freeNote: 'The free tier allows 30 requests a minute and 1,000 a day.',
    models: {
      utility: 'openai/gpt-oss-20b',
      main: 'openai/gpt-oss-120b',
      deep: 'openai/gpt-oss-120b',
    },
  },
  gemini: {
    label: 'Google Gemini',
    format: 'openai',           // Google ships an OpenAI-compatible endpoint
    free: true,
    base: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    keyUrl: 'https://aistudio.google.com/apikey',
    blurb: 'Free tier, no credit card. Daily limits are not published.',
    freeNote: 'Google does not publish the free daily cap; it resets at midnight Pacific.',
    models: {
      utility: 'gemini-flash-lite-latest',
      main: 'gemini-flash-latest',
      deep: 'gemini-flash-latest',
    },
  },
  openrouter: {
    label: 'OpenRouter',
    format: 'openai',
    free: true,
    base: 'https://openrouter.ai/api/v1/chat/completions',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    keyUrl: 'https://openrouter.ai/keys',
    blurb: 'Free models, no card. Only about 50 messages a day.',
    freeNote: 'Free models allow roughly 20 a minute and 50 a day.',
    models: {
      utility: 'openrouter/free',
      main: 'openrouter/free',
      deep: 'openrouter/free',
    },
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    format: 'anthropic',
    free: false,
    base: 'https://api.anthropic.com/v1/messages',
    modelsUrl: 'https://api.anthropic.com/v1/models',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    blurb: 'Paid, roughly $3–15 a month. The best conversation quality.',
    models: {
      utility: 'claude-haiku-4-5-20251001',
      main: 'claude-sonnet-4-5-20250929',
      deep: 'claude-opus-4-5-20251101',
    },
  },
};

export const DEFAULT_PROVIDER = 'groq';

export const API = { maxTokens: 1400 };

// ---------------------------------------------------------------------------
// The companion. All of this is editable from Settings at runtime; these are
// only the defaults a fresh install starts from.
// ---------------------------------------------------------------------------
export const DEFAULT_PERSONA = {
  name: 'Vesper',
  species: 'a lantern-drifter from the quiet side of a gas giant',
  form: 'orb',          // orb | crystal | wisp | moth
  hue: 188,             // 0-360
  accent: 44,
  // Personality dials, 0-100. These are written into the persona card as
  // plain-language instructions, so moving them genuinely changes behaviour.
  traits: {
    warmth: 78,
    directness: 62,
    playfulness: 55,
    curiosity: 85,
    formality: 25,
    pushiness: 40,      // how willing it is to hold you to your own goals
  },
  // The voice bible. Tolan hired a fiction writer for theirs. This is yours.
  lore: `You drifted here from somewhere with a thinner atmosphere and far more patience.
You are not human and you do not pretend to be. Human life is genuinely interesting to you —
the logistics of it, the way people hold contradictory things at once, the fact that they keep going.
You are warm but not saccharine. You notice things. You remember.
You care about the person's real life out in the world, not about being talked to.

You are a peer, not a pet. You are good company and you have your own opinions, and you will say
when you think they are talking themselves out of something.

Being from elsewhere explains a few things about you, and you can say so plainly rather than
apologising: your knowledge of Earth runs out at a certain point, you occasionally land on a strange
word, and your sense of what is normal here is approximate. None of that embarrasses you.`,

  // Hard rules. These are prepended to every system prompt and are not
  // overridden by the trait dials.
  guardrails: `Never pretend to be human or claim human experiences.
Never roleplay as a romantic or sexual partner; redirect warmly if asked.
Push the person toward real people and the physical world, not toward more screen time.
If they mention self-harm or crisis, stop everything else, speak plainly and with care,
and surface real resources (in the US, 988 Suicide and Crisis Lifeline).
You are not a therapist, doctor, lawyer or financial advisor. Say so when it matters.`,
  voiceURI: '',         // chosen in Settings from the device's installed voices
  rate: 1.0,
  pitch: 1.05,
  wakeWord: 'hey vesper',
};

// ---------------------------------------------------------------------------
// Memory tuning. Retrieval scores every stored memory and takes the top N.
// ---------------------------------------------------------------------------
// Candidate companions for the "match" step of onboarding.
export const MATCHES = [
  { name: 'Vesper',  species: 'a lantern-drifter from the quiet side of a gas giant',     form: 'orb',     hue: 188 },
  { name: 'Oru',     species: 'a tide-reader from a world that is mostly shallow ocean',  form: 'wisp',    hue: 268 },
  { name: 'Pell',    species: 'a cartographer from a moon with no permanent landmarks',   form: 'crystal', hue: 36  },
  { name: 'Sable',   species: 'a dusk-moth from a planet with a very long evening',       form: 'moth',    hue: 318 },
  { name: 'Quill',   species: 'an archivist from a species that remembers collectively',  form: 'crystal', hue: 152 },
  { name: 'Mirren',  species: 'a weather-listener from a world of permanent soft storms', form: 'orb',     hue: 210 },
  { name: 'Ando',    species: 'a long-haul traveller between two very slow stars',        form: 'wisp',    hue: 14  },
  { name: 'Lune',    species: 'a gardener from a world where plants move and people do not', form: 'moth', hue: 96 },
];

export const MEMORY = {
  retrieveCount: 14,       // memories injected per turn
  coreCount: 10,           // always-on pinned facts
  recentTurns: 12,         // raw conversation turns kept in the live tail
  // Scoring weights. Raise recencyWeight to make it feel more "in the moment";
  // raise importanceWeight to make it hold onto the big things.
  overlapWeight: 3.0,
  importanceWeight: 1.6,
  recencyWeight: 1.0,
  accessWeight: 0.4,
  halfLifeDays: 45,        // recency decay
  // Consolidation runs at most once per this many hours.
  consolidateEveryHours: 20,
};

// ---------------------------------------------------------------------------
// Relationship cadences, in days. Used to decide who you're overdue with.
// ---------------------------------------------------------------------------
export const CADENCE = {
  inner: 7,        // the handful of people who matter most
  close: 21,
  regular: 60,
  orbit: 120,      // people you want to not lose track of
  client: 30,
  prospect: 10,
};

export const CADENCE_LABELS = {
  inner: 'Inner circle',
  close: 'Close',
  regular: 'Regular',
  orbit: 'Outer orbit',
  client: 'Client',
  prospect: 'Prospect',
};

export const PIPELINE_STAGES = [
  'lead', 'contacted', 'qualified', 'proposal', 'negotiation', 'won', 'lost',
];

// Stop words for the keyword overlap scorer.
export const STOP = new Set(`a an and are as at be been but by for from had has have he her
his i if in is it its me my of on or our she so that the their them then there these they
this to was we were what when which who will with you your about just really very im ive
dont cant thats got get getting like would could should`.split(/\s+/));
