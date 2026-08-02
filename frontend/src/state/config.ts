// PlatFormula.ONE — persisted runtime config.
// Gateway + reasoning endpoint + persona.

import { storage } from "@/src/utils/storage";

const KEY_GATEWAY = "pf1.gateway";
const KEY_LLAMA = "pf1.llama";
const KEY_PERSONA = "pf1.activePersona";
const KEY_LISTENING = "pf1.listening";
const KEY_TIER = "pf1.tier";
const KEY_GATEWAY_TOKEN_SECURE = "pf1.gateway.token";
const KEY_CONTROL_TOKEN_SECURE = "pf1.control.token";

export interface GatewaySettings {
  url: string;
}

export interface LlamaSettings {
  url: string;
  model?: string;
}

export type ReasoningTier = "llama_local" | "rule_based";

export const config = {
  async getGateway(): Promise<GatewaySettings> {
    const raw = await storage.getItem<any>(KEY_GATEWAY, null);
    return { url: raw?.url ?? "" };
  },
  async setGateway(g: GatewaySettings) {
    await storage.setItem(KEY_GATEWAY, g as any);
  },
  async getGatewayToken(): Promise<string> {
    const t = await storage.secureGet<string>(KEY_GATEWAY_TOKEN_SECURE, "");
    return t ?? "";
  },
  async setGatewayToken(token: string) {
    await storage.secureSet(KEY_GATEWAY_TOKEN_SECURE, token);
  },

  /** Owner token for the control plane itself — gates approvals and audit. */
  async getControlToken(): Promise<string> {
    const t = await storage.secureGet<string>(KEY_CONTROL_TOKEN_SECURE, "");
    return t ?? "";
  },
  async setControlToken(token: string) {
    await storage.secureSet(KEY_CONTROL_TOKEN_SECURE, token);
  },

  async getLlama(): Promise<LlamaSettings> {
    const raw = await storage.getItem<any>(KEY_LLAMA, null);
    return { url: raw?.url ?? "", model: raw?.model };
  },
  async setLlama(l: LlamaSettings) {
    await storage.setItem(KEY_LLAMA, l as any);
  },

  async getPersona(): Promise<string> {
    return (await storage.getItem<string>(KEY_PERSONA, "persona-owner")) ?? "persona-owner";
  },
  async setPersona(id: string) {
    await storage.setItem(KEY_PERSONA, id);
  },

  async getListening(): Promise<boolean> {
    return (await storage.getItem<boolean>(KEY_LISTENING, false)) ?? false;
  },
  async setListening(v: boolean) {
    await storage.setItem(KEY_LISTENING, v);
  },

  async getTier(): Promise<ReasoningTier> {
    const t = await storage.getItem<string>(KEY_TIER, "rule_based");
    return (t === "llama_local" ? "llama_local" : "rule_based") as ReasoningTier;
  },
  async setTier(t: ReasoningTier) {
    await storage.setItem(KEY_TIER, t);
  },
};
