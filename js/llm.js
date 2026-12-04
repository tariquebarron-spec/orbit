// llm.js — one normalized interface over several model providers.
//
// Internally the whole app speaks Anthropic's shape (content blocks, tool_use,
// tool_result) because it is the most expressive. Providers that speak the
// OpenAI chat format are translated at this boundary and nowhere else, so
// brain.js and tools.js never learn which provider is in use.
//
// Verified from a browser on 2026-12-04: Groq, Gemini (OpenAI-compatible
// endpoint) and OpenRouter all send permissive CORS headers, so a static page
// can call them directly with no server in the middle.

import { PROVIDERS, DEFAULT_PROVIDER } from './config.js';
import * as db from './store.js';

let _cache = null;

/** Current provider settings: which provider, which key, which models. */
export async function getConfig() {
  if (_cache) return _cache;
  const id = (await db.getSetting('provider', DEFAULT_PROVIDER)) || DEFAULT_PROVIDER;
  const def = PROVIDERS[id] || PROVIDERS[DEFAULT_PROVIDER];
  _cache = {
    id,
    def,
    key: (await db.getSetting(`key:${id}`, '')) || '',
    proxy: (await db.getSetting('proxyUrl', '')) || '',
    models: { ...def.models, ...((await db.getSetting(`models:${id}`, null)) || {}) },
  };
  return _cache;
}

export function invalidate() { _cache = null; }

export async function setProvider(id) {
  await db.setSetting('provider', id);
  invalidate();
}

export async function setKey(id, key) {
  await db.setSetting(`key:${id}`, key || '');
  invalidate();
}

export async function getKey(id) {
  return (await db.getSetting(`key:${id}`, '')) || '';
}

export async function setModels(id, models) {
  await db.setSetting(`models:${id}`, models);
  invalidate();
}

export async function setProxy(url) {
  await db.setSetting('proxyUrl', url || '');
  invalidate();
}

export async function getProxy() {
  return (await db.getSetting('proxyUrl', '')) || '';
}

export class NoKeyError extends Error {
  constructor() { super('No API key set'); this.name = 'NoKeyError'; }
}

// ---------------------------------------------------------------------------
// Request building
// ---------------------------------------------------------------------------

async function endpoint(cfg) {
  if (cfg.proxy) return { url: cfg.proxy, headers: { 'content-type': 'application/json' } };
  if (!cfg.key) throw new NoKeyError();
  const h = { 'content-type': 'application/json' };
  if (cfg.def.format === 'anthropic') {
    h['x-api-key'] = cfg.key;
    h['anthropic-version'] = '2023-06-01';
    h['anthropic-dangerous-direct-browser-access'] = 'true';
  } else {
    h['authorization'] = `Bearer ${cfg.key}`;
    // OpenRouter asks for these; harmless elsewhere.
    if (cfg.id === 'openrouter') {
      h['http-referer'] = location.origin;
      h['x-title'] = 'Orbit';
    }
  }
  return { url: cfg.def.base, headers: h };
}

/** Anthropic content blocks -> OpenAI chat messages. */
function toOpenAIMessages(system, messages) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    if (m.role === 'assistant') {
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = m.content.filter((b) => b.type === 'tool_use').map((b) => ({
        id: b.id, type: 'function',
        function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
      }));
      const msg = { role: 'assistant', content: text || null };
      if (calls.length) msg.tool_calls = calls;
      out.push(msg);
    } else {
      // A user turn carrying tool results becomes one 'tool' message each.
      for (const b of m.content) {
        if (b.type === 'tool_result') {
          out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: String(b.content ?? '') });
        } else if (b.type === 'text') {
          out.push({ role: 'user', content: b.text });
        }
      }
    }
  }
  return out;
}

function toOpenAITools(tools) {
  return (tools || []).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

function buildBody(cfg, { model, system, messages, maxTokens, tools, temperature, stream }) {
  if (cfg.def.format === 'anthropic') {
    const body = { model, max_tokens: maxTokens, messages };
    if (system) body.system = system;
    if (tools?.length) body.tools = tools;
    if (typeof temperature === 'number') body.temperature = temperature;
    if (stream) body.stream = true;
    return body;
  }
  const body = {
    model,
    messages: toOpenAIMessages(system, messages),
    max_tokens: maxTokens,
  };
  if (tools?.length) body.tools = toOpenAITools(tools);
  if (typeof temperature === 'number') body.temperature = temperature;
  if (stream) body.stream = true;
  return body;
}

/** Resolve a tier name ('utility'|'main'|'deep') to this provider's model id. */
function resolveModel(cfg, tier, explicit) {
  if (explicit) return explicit;
  return cfg.models[tier] || cfg.models.main;
}

// ---------------------------------------------------------------------------
// Response normalizing — everything comes back in Anthropic shape
// ---------------------------------------------------------------------------

function normalizeAnthropic(data) {
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const toolUses = (data.content || []).filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, name: b.name, input: b.input }));
  return { text, toolUses, content: data.content || [], stopReason: data.stop_reason, usage: data.usage };
}

function normalizeOpenAI(data) {
  const msg = data.choices?.[0]?.message || {};
  // `reasoning` is the model thinking out loud; it is not the reply.
  const text = msg.content || '';
  const toolUses = (msg.tool_calls || []).map((c) => {
    let input = {};
    try { input = c.function?.arguments ? JSON.parse(c.function.arguments) : {}; } catch { input = {}; }
    return { id: c.id, name: c.function?.name, input };
  });
  const content = [];
  if (text) content.push({ type: 'text', text });
  for (const t of toolUses) content.push({ type: 'tool_use', id: t.id, name: t.name, input: t.input });
  const finish = data.choices?.[0]?.finish_reason;
  return {
    text, toolUses, content,
    stopReason: finish === 'tool_calls' || toolUses.length ? 'tool_use' : finish,
    usage: data.usage,
  };
}

// ---------------------------------------------------------------------------
// Public calls
// ---------------------------------------------------------------------------

export async function callLLM({ tier = 'main', model, system, messages, maxTokens = 1400, tools, temperature }) {
  const cfg = await getConfig();
  const { url, headers } = await endpoint(cfg);
  const body = buildBody(cfg, {
    model: resolveModel(cfg, tier, model), system, messages, maxTokens, tools, temperature,
  });
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw await describe(res, cfg);
  const data = await res.json();
  return cfg.def.format === 'anthropic' ? normalizeAnthropic(data) : normalizeOpenAI(data);
}

export async function streamLLM({
  tier = 'main', model, system, messages, maxTokens = 1400, tools, temperature, onDelta, signal,
}) {
  const cfg = await getConfig();
  const { url, headers } = await endpoint(cfg);
  const body = buildBody(cfg, {
    model: resolveModel(cfg, tier, model), system, messages, maxTokens, tools, temperature, stream: true,
  });

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw await describe(res, cfg);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const anthropic = cfg.def.format === 'anthropic';

  // Accumulators shared by both parsers.
  let text = '';
  const blocks = [];          // anthropic: by index
  const calls = [];           // openai: by index
  let stopReason = null;
  let usage = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let ev;
      try { ev = JSON.parse(payload); } catch { continue; }

      if (anthropic) {
        switch (ev.type) {
          case 'content_block_start':
            blocks[ev.index] = ev.content_block.type === 'tool_use'
              ? { type: 'tool_use', id: ev.content_block.id, name: ev.content_block.name, partial: '' }
              : { type: 'text', text: '' };
            break;
          case 'content_block_delta': {
            const b = blocks[ev.index];
            if (!b) break;
            if (ev.delta.type === 'text_delta') {
              b.text += ev.delta.text; text += ev.delta.text; onDelta?.(ev.delta.text);
            } else if (ev.delta.type === 'input_json_delta') {
              b.partial += ev.delta.partial_json;
            }
            break;
          }
          case 'message_delta':
            stopReason = ev.delta?.stop_reason ?? stopReason;
            usage = ev.usage ?? usage;
            break;
          case 'error':
            throw new Error(ev.error?.message || 'stream error');
        }
      } else {
        const choice = ev.choices?.[0];
        if (!choice) { usage = ev.usage ?? usage; continue; }
        const d = choice.delta || {};
        if (d.content) { text += d.content; onDelta?.(d.content); }
        for (const tc of d.tool_calls || []) {
          const i = tc.index ?? 0;
          calls[i] = calls[i] || { id: '', name: '', partial: '' };
          if (tc.id) calls[i].id = tc.id;
          if (tc.function?.name) calls[i].name = tc.function.name;
          if (tc.function?.arguments) calls[i].partial += tc.function.arguments;
        }
        if (choice.finish_reason) stopReason = choice.finish_reason;
        usage = ev.usage ?? usage;
      }
    }
  }

  const toolUses = [];
  const content = [];
  if (anthropic) {
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === 'text') { content.push({ type: 'text', text: b.text }); continue; }
      let input = {};
      try { input = b.partial ? JSON.parse(b.partial) : {}; } catch { input = {}; }
      toolUses.push({ id: b.id, name: b.name, input });
      content.push({ type: 'tool_use', id: b.id, name: b.name, input });
    }
  } else {
    if (text) content.push({ type: 'text', text });
    for (const c of calls) {
      if (!c || !c.name) continue;
      let input = {};
      try { input = c.partial ? JSON.parse(c.partial) : {}; } catch { input = {}; }
      const id = c.id || `call_${toolUses.length}`;
      toolUses.push({ id, name: c.name, input });
      content.push({ type: 'tool_use', id, name: c.name, input });
    }
    if (stopReason === 'tool_calls' || toolUses.length) stopReason = 'tool_use';
  }

  return { text, toolUses, content, stopReason, usage };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function describe(res, cfg) {
  const detail = await res.text().catch(() => '');
  if (res.status === 429) {
    return new Error(`Rate limited by ${cfg.def.label}. ${cfg.def.freeNote || ''} Try again shortly.`.trim());
  }
  if (res.status === 401 || res.status === 403) {
    return new Error(`${cfg.def.label} rejected the API key. Check it in Settings.`);
  }
  let msg = detail.slice(0, 300);
  try {
    const j = JSON.parse(detail);
    msg = j.error?.message || j.message || msg;
    // A wrong or retired model id is the most common setup failure; say so.
    if (/model/i.test(msg) && /not found|does not exist|decommission|invalid/i.test(msg)) {
      msg += ' — open Settings → Connection → Load models and pick one that exists.';
    }
  } catch { /* leave the raw text */ }
  return new Error(`${cfg.def.label} ${res.status}: ${msg}`);
}

/** Ask the provider which models the key can actually use. */
export async function listModels() {
  const cfg = await getConfig();
  if (!cfg.key) throw new NoKeyError();
  const url = cfg.def.modelsUrl;
  if (!url) return [];
  const headers = cfg.def.format === 'anthropic'
    ? { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
    : { authorization: `Bearer ${cfg.key}` };
  const res = await fetch(url, { headers });
  if (!res.ok) throw await describe(res, cfg);
  const data = await res.json();
  const rows = data.data || data.models || [];
  return rows
    .map((m) => m.id || m.name || '')
    .filter(Boolean)
    .map((id) => id.replace(/^models\//, ''))
    .sort();
}

/**
 * Credential check.
 *
 * Deliberately permissive. Reasoning models (Groq's gpt-oss family among
 * them) spend part of their token budget thinking before they emit anything
 * visible, so a tight budget or a check for one exact word reports a perfectly
 * good key as broken. callLLM throws on any non-2xx, so reaching the end here
 * already proves the key, the endpoint and the model id all work.
 */
export async function testConnection() {
  const res = await callLLM({
    tier: 'utility',
    maxTokens: 300,
    messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
  });
  return { ok: true, sample: (res.text || '').trim().slice(0, 60) };
}
