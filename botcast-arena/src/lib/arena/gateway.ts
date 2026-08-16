import {
  ArenaError,
  HUMAN_PROVIDER_ID,
  type CapabilityFlags,
  type DerivedSeat,
} from '@/lib/contracts';

const MODULE_ID = 'M04_MODEL_GATEWAY';

/**
 * M04_MODEL_GATEWAY — pinned registry, health, and the real call path.
 *
 * Two rules govern everything here:
 *
 *   "No silent provider fallback when model identity matters."
 *   "No fake telemetry, fake integrations, or inferred success."
 *
 * So: an unavailable pinned model raises and the seat is BLOCKED; and every
 * telemetry field is either measured or null. Nothing is defaulted to zero.
 */

export type ProviderProtocol = 'anthropic' | 'openai-compatible';

export interface ProviderDescriptor {
  provider: string;
  protocol: ProviderProtocol;
  /** Env var that must be present for this provider to be usable. */
  credential_env: string;
  /** Env var overriding the base URL (required for local model endpoints). */
  base_url_env: string;
  default_base_url: string | null;
  capabilities: CapabilityFlags;
}

export const PROVIDER_REGISTRY: ProviderDescriptor[] = [
  {
    provider: 'anthropic',
    protocol: 'anthropic',
    credential_env: 'ANTHROPIC_API_KEY',
    base_url_env: 'ANTHROPIC_BASE_URL',
    default_base_url: 'https://api.anthropic.com',
    capabilities: { streaming: true, tools: true, vision: true, audio: false, context_tokens: 200000 },
  },
  {
    provider: 'openai',
    protocol: 'openai-compatible',
    credential_env: 'OPENAI_API_KEY',
    base_url_env: 'OPENAI_BASE_URL',
    default_base_url: 'https://api.openai.com',
    capabilities: { streaming: true, tools: true, vision: true, audio: true, context_tokens: 128000 },
  },
  {
    provider: 'google',
    protocol: 'openai-compatible',
    credential_env: 'GOOGLE_API_KEY',
    base_url_env: 'GOOGLE_BASE_URL',
    default_base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    capabilities: { streaming: true, tools: true, vision: true, audio: true, context_tokens: 1000000 },
  },
  {
    provider: 'xai',
    protocol: 'openai-compatible',
    credential_env: 'XAI_API_KEY',
    base_url_env: 'XAI_BASE_URL',
    default_base_url: 'https://api.x.ai',
    capabilities: { streaming: true, tools: true, vision: false, audio: false, context_tokens: 131072 },
  },
  {
    provider: 'openrouter',
    protocol: 'openai-compatible',
    credential_env: 'OPENROUTER_API_KEY',
    base_url_env: 'OPENROUTER_BASE_URL',
    default_base_url: 'https://openrouter.ai/api',
    capabilities: { streaming: true, tools: true, vision: true, audio: false, context_tokens: null },
  },
  {
    provider: 'ollama',
    protocol: 'openai-compatible',
    // Local endpoints authenticate by reachability, not by key; the base URL
    // is what must be registered.
    credential_env: 'OLLAMA_BASE_URL',
    base_url_env: 'OLLAMA_BASE_URL',
    default_base_url: null,
    capabilities: { streaming: true, tools: true, vision: false, audio: false, context_tokens: null },
  },
];

export function findProvider(providerId: string): ProviderDescriptor | undefined {
  return PROVIDER_REGISTRY.find((p) => p.provider === providerId);
}

export function capabilitiesFor(providerId: string): CapabilityFlags {
  return (
    findProvider(providerId)?.capabilities ?? {
      streaming: false,
      tools: false,
      vision: false,
      audio: false,
      context_tokens: null,
    }
  );
}

export function describeBinding(providerId: string): { accountRef: string | null } {
  const descriptor = findProvider(providerId);
  if (!descriptor) return { accountRef: null };
  // BYOK isolation: we record which credential slot a seat draws on, never the
  // credential itself.
  return { accountRef: `env:${descriptor.credential_env}` };
}

export interface ProviderHealth {
  provider: string;
  configured: boolean;
  status: 'CONFIGURED' | 'UNCONFIGURED';
  base_url_configured: boolean;
}

export function providerHealth(): ProviderHealth[] {
  return PROVIDER_REGISTRY.map((descriptor) => {
    const configured = Boolean(process.env[descriptor.credential_env]);
    return {
      provider: descriptor.provider,
      configured,
      status: configured ? 'CONFIGURED' : 'UNCONFIGURED',
      base_url_configured: Boolean(
        process.env[descriptor.base_url_env] ?? descriptor.default_base_url,
      ),
    };
  });
}

export function anyProviderConfigured(): boolean {
  return providerHealth().some((p) => p.configured);
}

/**
 * Verify a seat's pinned binding before it may take a turn.
 *
 * Throws rather than degrading; the caller marks the seat BLOCKED with the
 * message. There is deliberately no "try the next provider" branch.
 */
export function assertBindingUsable(binding: {
  provider_id: string;
  model_id: string;
}): ProviderDescriptor {
  if (binding.provider_id === HUMAN_PROVIDER_ID) {
    throw new ArenaError(
      'CONTRACT_VIOLATION',
      'human seats do not generate model turns',
      MODULE_ID,
    );
  }
  const descriptor = findProvider(binding.provider_id);
  if (!descriptor) {
    throw new ArenaError(
      'PROVIDER_UNCONFIGURED',
      `provider ${binding.provider_id} is not in the registry`,
      MODULE_ID,
      { provider: binding.provider_id },
    );
  }
  if (!process.env[descriptor.credential_env]) {
    throw new ArenaError(
      'PROVIDER_UNCONFIGURED',
      `provider ${binding.provider_id} has no credential (${descriptor.credential_env} unset); refusing to substitute another provider`,
      MODULE_ID,
      { provider: binding.provider_id, required_env: descriptor.credential_env },
    );
  }
  if (!binding.model_id || binding.model_id === 'UNPINNED') {
    throw new ArenaError(
      'MODEL_BINDING_UNAVAILABLE',
      `seat has no pinned model_id (got "${binding.model_id}"); a judged turn requires an exact model`,
      MODULE_ID,
    );
  }
  return descriptor;
}

/**
 * Operator-supplied pricing, as JSON in BOTCAST_MODEL_PRICING:
 *
 *   {"claude-sonnet-5": {"input_per_mtok": 3, "output_per_mtok": 15}}
 *
 * Deliberately not shipped with a built-in price table. Published prices drift
 * and vary by contract; a hardcoded guess would be exactly the "fake telemetry"
 * the architecture principles forbid. No pricing configured → cost_usd null.
 */
function pricingFor(
  modelId: string,
): { input_per_mtok: number; output_per_mtok: number } | null {
  const raw = process.env.BOTCAST_MODEL_PRICING;
  if (!raw) return null;
  try {
    const table = JSON.parse(raw) as Record<
      string,
      { input_per_mtok?: number; output_per_mtok?: number }
    >;
    const entry = table[modelId];
    if (!entry) return null;
    if (typeof entry.input_per_mtok !== 'number' || typeof entry.output_per_mtok !== 'number') {
      return null;
    }
    return { input_per_mtok: entry.input_per_mtok, output_per_mtok: entry.output_per_mtok };
  } catch {
    return null;
  }
}

export interface TurnTelemetry {
  provider_id: string;
  model_id: string;
  model_version: string | null;
  provider_request_id: string | null;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  attempts: number;
}

export interface GeneratedTurn {
  text: string;
  telemetry: TurnTelemetry;
}

export interface GenerateOptions {
  system: string;
  prompt: string;
  maxTokens?: number;
  /** Test seam. Defaults to global fetch; never used to fake a real call. */
  fetchImpl?: typeof fetch;
  /** Retry ceiling for transient provider failures. */
  maxAttempts?: number;
}

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

/**
 * Generate one turn for a seat through its pinned binding.
 *
 * Retries only transient transport failures, and only against the same pinned
 * model — never another provider. Every field in the returned telemetry is
 * measured from the actual exchange.
 */
export async function generateTurn(
  seat: DerivedSeat,
  options: GenerateOptions,
): Promise<GeneratedTurn> {
  const descriptor = assertBindingUsable({
    provider_id: seat.provider_id,
    model_id: seat.model_id,
  });

  const doFetch = options.fetchImpl ?? fetch;
  const maxAttempts = options.maxAttempts ?? 3;
  const baseUrl = (
    process.env[descriptor.base_url_env] ??
    descriptor.default_base_url ??
    ''
  ).replace(/\/$/, '');

  if (!baseUrl) {
    throw new ArenaError(
      'PROVIDER_UNCONFIGURED',
      `provider ${descriptor.provider} has no base URL (${descriptor.base_url_env} unset)`,
      MODULE_ID,
    );
  }

  const apiKey = process.env[descriptor.credential_env] ?? '';
  const started = Date.now();
  let lastError: ArenaError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response =
        descriptor.protocol === 'anthropic'
          ? await callAnthropic(doFetch, baseUrl, apiKey, seat.model_id, options)
          : await callOpenAiCompatible(doFetch, baseUrl, apiKey, seat.model_id, options);

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const error = new ArenaError(
          response.status === 401 || response.status === 403
            ? 'PROVIDER_UNCONFIGURED'
            : 'MODEL_BINDING_UNAVAILABLE',
          `provider ${descriptor.provider} returned ${response.status}: ${body.slice(0, 400)}`,
          MODULE_ID,
          { provider: descriptor.provider, status: response.status, attempt },
        );
        if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts) {
          lastError = error;
          await sleep(backoffMs(attempt));
          continue;
        }
        throw error;
      }

      const parsed =
        descriptor.protocol === 'anthropic'
          ? parseAnthropic(await response.json())
          : parseOpenAi(await response.json());

      const latencyMs = Date.now() - started;
      const pricing = pricingFor(seat.model_id);
      const costUsd =
        pricing && parsed.inputTokens !== null && parsed.outputTokens !== null
          ? (parsed.inputTokens / 1_000_000) * pricing.input_per_mtok +
            (parsed.outputTokens / 1_000_000) * pricing.output_per_mtok
          : null;

      return {
        text: parsed.text,
        telemetry: {
          provider_id: descriptor.provider,
          // The exact model the provider says it served, when it reports one.
          model_id: parsed.servedModel ?? seat.model_id,
          model_version: parsed.servedModel ?? seat.model_version,
          provider_request_id: parsed.requestId,
          latency_ms: latencyMs,
          input_tokens: parsed.inputTokens,
          output_tokens: parsed.outputTokens,
          cost_usd: costUsd,
          attempts: attempt,
        },
      };
    } catch (error) {
      if (error instanceof ArenaError) {
        if (attempt < maxAttempts && error.code === 'MODEL_BINDING_UNAVAILABLE') {
          lastError = error;
          await sleep(backoffMs(attempt));
          continue;
        }
        throw error;
      }
      // Network-level failure. Retryable, but still against the same binding.
      const wrapped = new ArenaError(
        'MODEL_BINDING_UNAVAILABLE',
        `provider ${descriptor.provider} transport failure: ${
          error instanceof Error ? error.message : String(error)
        }`,
        MODULE_ID,
        { provider: descriptor.provider, attempt },
      );
      if (attempt < maxAttempts) {
        lastError = wrapped;
        await sleep(backoffMs(attempt));
        continue;
      }
      throw wrapped;
    }
  }

  throw (
    lastError ??
    new ArenaError('MODEL_BINDING_UNAVAILABLE', 'provider call failed', MODULE_ID)
  );
}

function backoffMs(attempt: number): number {
  return Math.min(2000, 200 * 2 ** (attempt - 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function callAnthropic(
  doFetch: typeof fetch,
  baseUrl: string,
  apiKey: string,
  modelId: string,
  options: GenerateOptions,
): Promise<Response> {
  return doFetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: modelId,
      max_tokens: options.maxTokens ?? 1024,
      system: options.system,
      messages: [{ role: 'user', content: options.prompt }],
    }),
  });
}

function callOpenAiCompatible(
  doFetch: typeof fetch,
  baseUrl: string,
  apiKey: string,
  modelId: string,
  options: GenerateOptions,
): Promise<Response> {
  return doFetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      max_tokens: options.maxTokens ?? 1024,
      messages: [
        { role: 'system', content: options.system },
        { role: 'user', content: options.prompt },
      ],
    }),
  });
}

interface ParsedResponse {
  text: string;
  requestId: string | null;
  servedModel: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

function parseAnthropic(body: unknown): ParsedResponse {
  const b = body as {
    id?: string;
    model?: string;
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = (b.content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('')
    .trim();
  if (!text) {
    throw new ArenaError('MODEL_BINDING_UNAVAILABLE', 'provider returned no text', MODULE_ID);
  }
  return {
    text,
    requestId: b.id ?? null,
    servedModel: b.model ?? null,
    inputTokens: numberOrNull(b.usage?.input_tokens),
    outputTokens: numberOrNull(b.usage?.output_tokens),
  };
}

function parseOpenAi(body: unknown): ParsedResponse {
  const b = body as {
    id?: string;
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = (b.choices?.[0]?.message?.content ?? '').trim();
  if (!text) {
    throw new ArenaError('MODEL_BINDING_UNAVAILABLE', 'provider returned no text', MODULE_ID);
  }
  return {
    text,
    requestId: b.id ?? null,
    servedModel: b.model ?? null,
    inputTokens: numberOrNull(b.usage?.prompt_tokens),
    outputTokens: numberOrNull(b.usage?.completion_tokens),
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
