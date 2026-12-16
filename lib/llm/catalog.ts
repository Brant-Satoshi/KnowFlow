export interface ChatModelOption {
  /** Model id sent as `model` in chat completions body. */
  id: string;
  /** Brand/proper-noun label; not translated. Descriptions come from i18n keyed by id. */
  label: string;
  free?: boolean;
  /** Can be sent Display Tools (ADR-017). Unflagged models get plain-text answers. */
  supportsTools?: boolean;
}

export const KIMI_CHAT_MODEL_ID = 'kimi-k3.1-pro';

export const CHAT_MODELS: ChatModelOption[] = [
  { id: 'openrouter/free', label: 'Auto' },
  { id: 'anthropic/claude-haiku-4-5', label: 'Claude Haiku 4.5', supportsTools: true },
  { id: 'deepseek/deepseek-chat-v3.1', label: 'DeepSeek Chat 3.1', supportsTools: true },
  { id: KIMI_CHAT_MODEL_ID, label: 'Kimi K3.1 Pro', supportsTools: true },
  { id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B', free: true },
];

// A tool-capable default, so new conversations get Answer Components (ADR-017).
export const DEFAULT_CHAT_MODEL_ID = 'anthropic/claude-haiku-4-5';

const DEFAULT_CHAT_MODEL = CHAT_MODELS.find(m => m.id === DEFAULT_CHAT_MODEL_ID)!;

export function getChatModel(id?: string | null): ChatModelOption {
  if (!id) return DEFAULT_CHAT_MODEL;
  return CHAT_MODELS.find(m => m.id === id) ?? DEFAULT_CHAT_MODEL;
}

/** Whether a model may be sent tools. A model outside the catalog (env override) may not. */
export function chatModelSupportsTools(id: string): boolean {
  return CHAT_MODELS.some(m => m.id === id && m.supportsTools === true);
}

export function isKnownChatModel(id: string): boolean {
  return CHAT_MODELS.some(m => m.id === id);
}
