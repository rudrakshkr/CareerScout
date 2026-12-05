export type LocalAiProvider = 'ollama' | 'openai_compatible';

export interface OllamaStatus {
  reachable: boolean;
  baseUrl: string;
  models: string[];
  error: string | null;
  provider?: LocalAiProvider | null;
}

interface NormalizedEndpoints {
  displayBase: string;
  ollamaBase: string;
  openAiBase: string;
  preferOpenAi: boolean;
}

interface CachedBackend {
  provider: LocalAiProvider;
  models: string[];
  expiresAt: number;
}

const backendCache = new Map<string, CachedBackend>();
const CACHE_TTL_MS = 60_000;

export function stripThinkingTags(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/giu, '')
    .replace(/<\/?think>/giu, '')
    .trim();
}

function normalizeEndpoints(baseUrl: string): NormalizedEndpoints {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '');
  const explicitV1 = /\/v1$/iu.test(trimmed);
  const ollamaBase = trimmed.replace(/\/v1$/iu, '');
  const openAiBase = explicitV1 ? trimmed : `${trimmed}/v1`;
  const preferOpenAi = explicitV1 || /:1234(?:\/|$)/u.test(trimmed);
  return {
    displayBase: trimmed,
    ollamaBase,
    openAiBase,
    preferOpenAi,
  };
}

async function probeOllama(ollamaBase: string): Promise<{ ok: boolean; models: string[]; error: string | null }> {
  try {
    const res = await fetch(`${ollamaBase}/api/tags`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { ok: false, models: [], error: `Ollama returned HTTP ${res.status}.` };
    }
    const payload = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (payload.models ?? [])
      .map((m) => m.name?.trim())
      .filter((name): name is string => Boolean(name));
    return { ok: true, models, error: null };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : 'Ollama endpoint is not reachable.',
    };
  }
}

async function probeOpenAiCompatible(openAiBase: string): Promise<{ ok: boolean; models: string[]; error: string | null }> {
  try {
    const res = await fetch(`${openAiBase}/models`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { ok: false, models: [], error: `OpenAI-compatible server returned HTTP ${res.status}.` };
    }
    const payload = (await res.json()) as { data?: Array<{ id?: string }> };
    if (!Array.isArray(payload.data)) {
      return { ok: false, models: [], error: 'Unexpected /v1/models payload.' };
    }
    const allIds = payload.data
      .map((m) => m.id?.trim())
      .filter((id): id is string => Boolean(id));
    const chatModels = allIds.filter((id) => !/\bembed(?:ding)?\b/iu.test(id));
    return { ok: true, models: chatModels.length > 0 ? chatModels : allIds, error: null };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : 'OpenAI-compatible endpoint is not reachable.',
    };
  }
}

export async function inspectOllama(baseUrl: string): Promise<OllamaStatus> {
  const ep = normalizeEndpoints(baseUrl);
  const order: LocalAiProvider[] = ep.preferOpenAi
    ? ['openai_compatible', 'ollama']
    : ['ollama', 'openai_compatible'];

  let lastError: string | null = null;

  for (const provider of order) {
    const probe =
      provider === 'ollama'
        ? await probeOllama(ep.ollamaBase)
        : await probeOpenAiCompatible(ep.openAiBase);

    if (probe.ok) {
      backendCache.set(ep.displayBase, {
        provider,
        models: probe.models,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return {
        reachable: true,
        baseUrl: ep.displayBase,
        models: probe.models,
        error: null,
        provider,
      };
    }
    lastError = probe.error;
  }

  backendCache.delete(ep.displayBase);
  return {
    reachable: false,
    baseUrl: ep.displayBase,
    models: [],
    error: lastError ?? 'Local AI server (Ollama or LM Studio) is not reachable at this URL.',
    provider: null,
  };
}

async function resolveBackendAndModel(
  baseUrl: string,
  requestedModel: string | null,
): Promise<{ ep: NormalizedEndpoints; provider: LocalAiProvider; model: string } | null> {
  const ep = normalizeEndpoints(baseUrl);
  const cached = backendCache.get(ep.displayBase);

  let provider: LocalAiProvider | null = null;
  let models: string[] = [];

  if (cached && cached.expiresAt > Date.now()) {
    provider = cached.provider;
    models = cached.models;
  } else {
    const status = await inspectOllama(baseUrl);
    if (!status.reachable || !status.provider) return null;
    provider = status.provider;
    models = status.models;
  }

  const trimmed = requestedModel?.trim();
  let model = trimmed || null;
  if (!model) {
    if (models.length === 0) return null;
    const preferred = models.find((m) => /qwen3\.5.*4b|qwen3.*4b|gemma3.*4b/iu.test(m));
    model = preferred ?? models[0];
  }

  return { ep, provider, model };
}

async function postOllamaChat(
  ollamaBase: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<string | null> {
  const bodies: Array<Record<string, unknown>> = [
    { ...payload, think: false },
    payload,
  ];

  for (let i = 0; i < bodies.length; i += 1) {
    try {
      const res = await fetch(`${ollamaBase}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodies[i]),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 400 && i === 0) continue;
      if (!res.ok) return null;
      const data = (await res.json()) as { message?: { content?: string } };
      return data.message?.content ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

async function postOpenAiChat(
  openAiBase: string,
  payloadVariants: Array<Record<string, unknown>>,
  timeoutMs: number,
): Promise<string | null> {
  for (let i = 0; i < payloadVariants.length; i += 1) {
    try {
      const res = await fetch(`${openAiBase}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadVariants[i]),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ((res.status === 400 || res.status === 422) && i < payloadVariants.length - 1) {
        continue;
      }
      if (!res.ok) return null;
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      return data.choices?.[0]?.message?.content ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

function toStrictJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (schema.type === 'object' && !('additionalProperties' in schema)) {
    return { ...schema, additionalProperties: false };
  }
  return schema;
}

export async function ollamaChatText(options: {
  baseUrl: string;
  model: string | null;
  system: string;
  user: string;
  timeoutMs?: number;
  numPredict?: number;
  temperature?: number;
}): Promise<string | null> {
  const resolved = await resolveBackendAndModel(options.baseUrl, options.model);
  if (!resolved) return null;

  const timeoutMs = options.timeoutMs ?? 95_000;
  let raw: string | null = null;

  if (resolved.provider === 'openai_compatible') {
    raw = await postOpenAiChat(
      resolved.ep.openAiBase,
      [
        {
          model: resolved.model,
          stream: false,
          temperature: options.temperature ?? 0.25,
          max_tokens: Math.max(options.numPredict ?? 480, 600),
          messages: [
            { role: 'system', content: options.system },
            { role: 'user', content: options.user },
          ],
        },
      ],
      timeoutMs,
    );
  } else {
    raw = await postOllamaChat(
      resolved.ep.ollamaBase,
      {
        model: resolved.model,
        stream: false,
        keep_alive: '15m',
        options: {
          temperature: options.temperature ?? 0.25,
          num_ctx: 4096,
          num_predict: options.numPredict ?? 480,
        },
        messages: [
          { role: 'system', content: options.system },
          { role: 'user', content: options.user },
        ],
      },
      timeoutMs,
    );
  }

  if (!raw) return null;
  const content = stripThinkingTags(raw);
  return content.length >= 40 ? content : null;
}

export function extractJsonObject<T>(raw: string): T | null {
  const cleaned = stripThinkingTags(raw)
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/u, '')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function ollamaChatJson<T>(options: {
  baseUrl: string;
  model: string | null;
  system: string;
  user: string;
  schema?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<T | null> {
  const resolved = await resolveBackendAndModel(options.baseUrl, options.model);
  if (!resolved) return null;

  const timeoutMs = options.timeoutMs ?? 60_000;
  let raw: string | null = null;

  if (resolved.provider === 'openai_compatible') {
    const baseBody = {
      model: resolved.model,
      stream: false,
      temperature: 0,
      max_tokens: 360,
      messages: [
        { role: 'system', content: options.system },
        { role: 'user', content: options.user },
      ],
    };

    const variants: Array<Record<string, unknown>> = [];
    if (options.schema) {
      variants.push({
        ...baseBody,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'structured_response',
            strict: true,
            schema: toStrictJsonSchema(options.schema),
          },
        },
      });
    }
    variants.push({ ...baseBody, response_format: { type: 'json_object' } });
    variants.push(baseBody);

    raw = await postOpenAiChat(resolved.ep.openAiBase, variants, timeoutMs);
  } else {
    raw = await postOllamaChat(
      resolved.ep.ollamaBase,
      {
        model: resolved.model,
        stream: false,
        keep_alive: '15m',
        format: options.schema ?? 'json',
        options: {
          temperature: 0,
          num_ctx: 4096,
          num_predict: 220,
        },
        messages: [
          { role: 'system', content: options.system },
          { role: 'user', content: options.user },
        ],
      },
      timeoutMs,
    );
  }

  if (!raw) return null;
  return extractJsonObject<T>(raw);
}
