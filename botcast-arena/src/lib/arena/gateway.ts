import { ArenaError, type ProviderBinding } from '@/lib/contracts';

const MODULE_ID = 'M04_MODEL_GATEWAY';

/**
 * M04_MODEL_GATEWAY — registry and fail-closed binding check.
 *
 * This deployment ships no provider credentials. The contract-correct response
 * to that is refusal, not substitution: "Unavailable pinned model becomes
 * BLOCKED rather than silently substituting another provider."
 */

export interface ProviderDescriptor {
  provider: string;
  /** Env var that must be present for this provider to be usable. */
  credential_env: string;
  capabilities: {
    streaming: boolean;
    tools: boolean;
    vision: boolean;
    audio: boolean;
  };
}

export const PROVIDER_REGISTRY: ProviderDescriptor[] = [
  {
    provider: 'anthropic',
    credential_env: 'ANTHROPIC_API_KEY',
    capabilities: { streaming: true, tools: true, vision: true, audio: false },
  },
  {
    provider: 'openai',
    credential_env: 'OPENAI_API_KEY',
    capabilities: { streaming: true, tools: true, vision: true, audio: true },
  },
  {
    provider: 'google',
    credential_env: 'GOOGLE_API_KEY',
    capabilities: { streaming: true, tools: true, vision: true, audio: true },
  },
  {
    provider: 'xai',
    credential_env: 'XAI_API_KEY',
    capabilities: { streaming: true, tools: true, vision: false, audio: false },
  },
  {
    provider: 'openrouter',
    credential_env: 'OPENROUTER_API_KEY',
    capabilities: { streaming: true, tools: true, vision: true, audio: false },
  },
  {
    provider: 'ollama',
    credential_env: 'OLLAMA_BASE_URL',
    capabilities: { streaming: true, tools: true, vision: false, audio: false },
  },
];

export interface ProviderHealth {
  provider: string;
  configured: boolean;
  /** Never "probably up". Either a credential is present or it is not. */
  status: 'CONFIGURED' | 'UNCONFIGURED';
}

export function providerHealth(): ProviderHealth[] {
  return PROVIDER_REGISTRY.map((descriptor) => {
    const configured = Boolean(process.env[descriptor.credential_env]);
    return {
      provider: descriptor.provider,
      configured,
      status: configured ? 'CONFIGURED' : 'UNCONFIGURED',
    };
  });
}

/**
 * Verify a seat's pinned binding before it may take a judged turn.
 *
 * Throws rather than degrading. The caller is expected to mark the seat
 * BLOCKED with the returned reason.
 */
export function assertBindingUsable(binding: ProviderBinding): void {
  const descriptor = PROVIDER_REGISTRY.find((d) => d.provider === binding.provider);
  if (!descriptor) {
    throw new ArenaError(
      'PROVIDER_UNCONFIGURED',
      `provider ${binding.provider} is not in the registry`,
      MODULE_ID,
      { provider: binding.provider },
    );
  }
  if (!process.env[descriptor.credential_env]) {
    throw new ArenaError(
      'PROVIDER_UNCONFIGURED',
      `provider ${binding.provider} has no credential (${descriptor.credential_env} unset); refusing to substitute another provider`,
      MODULE_ID,
      { provider: binding.provider, required_env: descriptor.credential_env },
    );
  }
  if (!binding.model_id) {
    throw new ArenaError(
      'MODEL_BINDING_UNAVAILABLE',
      'binding has no pinned model_id',
      MODULE_ID,
    );
  }
}

export function anyProviderConfigured(): boolean {
  return providerHealth().some((p) => p.configured);
}
