import { ANTHROPIC_VERSION, APP_TOKEN, APP_VERSION, RELAY_URL } from "./config";

export type Protocol = "anthropic" | "openai";

export interface ProviderDef {
  id: string;
  name: string;
  protocol: Protocol;
  keyHint: string;
}

export const PROVIDERS: ProviderDef[] = [
  { id: "anthropic", name: "Anthropic", protocol: "anthropic", keyHint: "sk-ant-…" },
  { id: "openai", name: "OpenAI", protocol: "openai", keyHint: "sk-…" },
  { id: "google", name: "Google", protocol: "openai", keyHint: "AIza…" },
  { id: "openrouter", name: "OpenRouter", protocol: "openai", keyHint: "sk-or-…" },
  { id: "deepseek", name: "DeepSeek", protocol: "openai", keyHint: "sk-…" },
  { id: "mistral", name: "Mistral", protocol: "openai", keyHint: "Ключ Mistral" },
  { id: "xai", name: "xAI", protocol: "openai", keyHint: "xai-…" },
  { id: "groq", name: "Groq", protocol: "openai", keyHint: "gsk_…" },
];

export function providerOf(id: string): ProviderDef {
  return PROVIDERS.find((provider) => provider.id === id) ?? PROVIDERS[0];
}

export function guessProvider(key: string): string | null {
  const trimmed = key.trim();
  if (trimmed.startsWith("sk-ant-")) return "anthropic";
  if (trimmed.startsWith("sk-or-")) return "openrouter";
  if (trimmed.startsWith("AIza") || trimmed.startsWith("AQ.")) return "google";
  if (trimmed.startsWith("gsk_")) return "groq";
  if (trimmed.startsWith("xai-")) return "xai";
  if (/^sk-(proj|svcacct|admin)-/.test(trimmed)) return "openai";
  return null;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  maxInput: number | null;
  maxOutput: number | null;
  priceIn: number | null;
  priceOut: number | null;
}

export function modelRef(model: { provider: string; id: string }): string {
  return `${model.provider}/${model.id}`;
}

export function splitRef(ref: string): { provider: string; id: string } {
  const slash = ref.indexOf("/");
  return slash < 0 ? { provider: "anthropic", id: ref } : { provider: ref.slice(0, slash), id: ref.slice(slash + 1) };
}

export class RelayError extends Error {
  status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

export function relayHeaders(provider: string, key: string, deviceId: string): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Tarn-Token": APP_TOKEN,
    "X-Tarn-Device": deviceId,
    "X-Tarn-Version": APP_VERSION,
  };
  if (providerOf(provider).protocol === "anthropic") {
    headers["X-Api-Key"] = key;
    headers["Anthropic-Version"] = ANTHROPIC_VERSION;
  } else {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export function relayUrl(provider: string, path: string): string {
  return `${RELAY_URL}/v1/p/${provider}/${path}`;
}

const REGION_PHRASES = ["request not allowed", "country, region", "unsupported_country", "user location is not supported"];

export function describeFailure(status: number, body: string, providerName: string): string {
  let detail = "";
  let relay = false;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string; type?: string } | string; message?: string };
    if (typeof parsed.error === "object" && parsed.error) {
      detail = parsed.error.message ?? "";
      relay = parsed.error.type === "relay";
    } else if (typeof parsed.error === "string") {
      detail = parsed.error;
    } else if (parsed.message) {
      detail = parsed.message;
    }
  } catch {
    detail = body.slice(0, 300);
  }
  if (relay) {
    return detail || "Сервер Tarn отказал";
  }
  const lowered = detail.toLowerCase();
  if ((status === 400 || status === 403) && REGION_PHRASES.some((phrase) => lowered.includes(phrase))) {
    return `${providerName} не обслуживает этот регион`;
  }
  const badKey = /api.?key|authenticat|unauthori|invalid.*key|key.*invalid/i.test(detail);
  const summary =
    status === 401 || status === 403 || (status === 400 && badKey)
      ? `${providerName} не принял ключ. Проверь его в настройках`
      : status === 402
        ? `На счёте ${providerName} закончились средства`
        : status === 404
          ? `${providerName} не нашёл эту модель. Выбери другую`
          : status === 413
            ? "Запрос слишком большой для этой модели"
            : status === 429
              ? `${providerName} ограничил запросы. Подожди немного`
              : status === 529 || status >= 500
                ? `${providerName} сейчас перегружен. Попробуй ещё раз`
                : `${providerName} вернул ошибку ${status}`;
  return detail && !detail.includes("<html") ? `${summary}\n${detail}` : summary;
}

const NON_CHAT = ["embedding", "embed", "whisper", "tts", "dall-e", "moderation", "transcribe", "image", "audio", "realtime", "sora", "aqa", "search", "guard", "computer-use", "codex", "-instruct"];

function isChatModel(id: string): boolean {
  const lowered = id.toLowerCase();
  return !NON_CHAT.some((marker) => lowered.includes(marker));
}

const KNOWN_PRICES: [string, number, number][] = [
  ["claude-fable-5-2", 8, 40],
  ["claude-mythos-5-2", 8, 40],
  ["claude-fable-5-1", 10, 50],
  ["claude-mythos-5-1", 10, 50],
  ["claude-fable-5", 10, 50],
  ["claude-opus-5-5", 4, 20],
  ["claude-opus-5", 5, 25],
  ["claude-opus-4-8", 5, 25],
  ["claude-opus-4-7", 5, 25],
  ["claude-opus-4-6", 5, 25],
  ["claude-opus-4-5", 5, 25],
  ["claude-opus-4", 15, 75],
  ["claude-sonnet-5-5", 2, 10],
  ["claude-sonnet-5", 2, 10],
  ["claude-sonnet-4", 3, 15],
  ["claude-haiku-5-5", 0.1, 0.5],
  ["claude-haiku-4-5", 1, 5],
  ["claude-3-5-haiku", 0.8, 4],
  ["gpt-5-nano", 0.05, 0.4],
  ["gpt-5-mini", 0.25, 2],
  ["gpt-5", 1.25, 10],
  ["gpt-4.1-nano", 0.1, 0.4],
  ["gpt-4.1-mini", 0.4, 1.6],
  ["gpt-4.1", 2, 8],
  ["gpt-4o-mini", 0.15, 0.6],
  ["gpt-4o", 2.5, 10],
  ["o4-mini", 1.1, 4.4],
  ["o3-mini", 1.1, 4.4],
  ["o3", 2, 8],
  ["gemini-2.5-flash-lite", 0.1, 0.4],
  ["gemini-2.5-flash", 0.3, 2.5],
  ["gemini-2.5-pro", 1.25, 10],
  ["gemini-2.0-flash", 0.1, 0.4],
  ["deepseek-chat", 0.28, 0.42],
  ["deepseek-reasoner", 0.28, 0.42],
  ["grok-4", 3, 15],
  ["grok-3-mini", 0.3, 0.5],
  ["grok-3", 3, 15],
  ["mistral-large", 2, 6],
  ["mistral-medium", 0.4, 2],
  ["mistral-small", 0.1, 0.3],
];

const KNOWN_WINDOWS: [RegExp, number][] = [
  [/^claude-haiku-4-5|^claude-3/, 200_000],
  [/^claude-/, 1_000_000],
  [/^gpt-5/, 400_000],
  [/^gpt-4\.1/, 1_000_000],
  [/^gpt-4o|^o1|^gpt-4-turbo/, 128_000],
  [/^o3|^o4/, 200_000],
  [/gemini-(2\.5|3)/, 1_000_000],
  [/gemini/, 1_000_000],
  [/deepseek/, 128_000],
  [/grok-4/, 256_000],
  [/grok/, 131_072],
  [/mistral-large|mistral-medium|codestral/, 128_000],
];

function withoutDate(id: string): string {
  return id.replace(/-\d{8}$/, "").replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function knownPrice(id: string): [number, number] | null {
  const base = withoutDate(id.toLowerCase()).replace(/^models\//, "");
  const tail = base.includes("/") ? base.slice(base.lastIndexOf("/") + 1) : base;
  for (const [prefix, input, output] of KNOWN_PRICES) {
    if (tail === prefix || tail.startsWith(`${prefix}-`) || tail.startsWith(`${prefix}.`) || tail.startsWith(prefix)) {
      return [input, output];
    }
  }
  return null;
}

export function knownWindow(id: string): number | null {
  const lowered = id.toLowerCase();
  const tail = lowered.includes("/") ? lowered.slice(lowered.lastIndexOf("/") + 1) : lowered;
  for (const [pattern, size] of KNOWN_WINDOWS) {
    if (pattern.test(tail)) {
      return size;
    }
  }
  return null;
}

export function longPromptMultiplier(id: string, inputTokens: number): number {
  return withoutDate(id) === "claude-haiku-5-5" && inputTokens > 100_000 ? 5 : 1;
}

export function costOf(model: ModelInfo | undefined, id: string, inputTokens: number, outputTokens: number): number | null {
  const priceIn = model?.priceIn ?? knownPrice(id)?.[0] ?? null;
  const priceOut = model?.priceOut ?? knownPrice(id)?.[1] ?? null;
  if (priceIn === null || priceOut === null) {
    return null;
  }
  return ((inputTokens * priceIn + outputTokens * priceOut) / 1_000_000) * longPromptMultiplier(id, inputTokens);
}

interface RawModel {
  id?: string;
  name?: string;
  display_name?: string;
  max_input_tokens?: number;
  max_tokens?: number;
  context_length?: number;
  context_window?: number;
  max_context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  top_provider?: { max_completion_tokens?: number };
  created_at?: string;
  created?: number;
}

const DATED = /-\d{4}-\d{2}-\d{2}$|-\d{8}$|-\d{4}$|-preview-\d{2}-\d{2}$|-exp-\d{4}$/;

export function parseModels(provider: string, body: unknown): ModelInfo[] {
  const entries = ((body as { data?: RawModel[] })?.data ?? []) as RawModel[];
  const models: ModelInfo[] = [];
  for (const entry of entries) {
    if (!entry.id) {
      continue;
    }
    const id = entry.id.replace(/^models\//, "");
    if (!isChatModel(id)) {
      continue;
    }
    if (provider !== "anthropic" && provider !== "openrouter" && DATED.test(id)) {
      continue;
    }
    const promptPrice = entry.pricing?.prompt !== undefined ? Number(entry.pricing.prompt) : NaN;
    const completionPrice = entry.pricing?.completion !== undefined ? Number(entry.pricing.completion) : NaN;
    const known = knownPrice(id);
    models.push({
      provider,
      id,
      name: entry.display_name ?? (provider === "openrouter" ? entry.name : undefined) ?? id,
      maxInput: entry.max_input_tokens ?? entry.context_length ?? entry.context_window ?? entry.max_context_length ?? knownWindow(id),
      maxOutput: entry.max_tokens ?? entry.top_provider?.max_completion_tokens ?? null,
      priceIn: Number.isFinite(promptPrice) && promptPrice >= 0 ? promptPrice * 1_000_000 : known?.[0] ?? null,
      priceOut: Number.isFinite(completionPrice) && completionPrice >= 0 ? completionPrice * 1_000_000 : known?.[1] ?? null,
    });
  }
  const order = (model: ModelInfo) => {
    const id = model.id.toLowerCase();
    if (provider === "anthropic") {
      const rank = ["opus", "sonnet", "haiku", "fable", "mythos"].findIndex((family) => id.includes(family));
      return rank < 0 ? 9 : rank;
    }
    return 0;
  };
  models.sort((left, right) => order(left) - order(right) || right.id.localeCompare(left.id, "en", { numeric: true }));
  return models;
}

async function verifyOpenRouterKey(key: string, deviceId: string, signal?: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await fetch(relayUrl("openrouter", "key"), { headers: relayHeaders("openrouter", key, deviceId), signal });
  } catch {
    throw new RelayError("Нет связи с сервером Tarn. Проверь интернет", null);
  }
  if (!response.ok) {
    throw new RelayError(describeFailure(response.status, await response.text(), "OpenRouter"), response.status);
  }
}

export async function fetchModels(provider: string, key: string, deviceId: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  if (provider === "openrouter") {
    await verifyOpenRouterKey(key, deviceId, signal);
  }
  const path = provider === "anthropic" ? "models?limit=1000" : "models";
  let response: Response;
  try {
    response = await fetch(relayUrl(provider, path), { headers: relayHeaders(provider, key, deviceId), signal });
  } catch {
    throw new RelayError("Нет связи с сервером Tarn. Проверь интернет", null);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new RelayError(describeFailure(response.status, text, providerOf(provider).name), response.status);
  }
  try {
    return parseModels(provider, JSON.parse(text));
  } catch {
    throw new RelayError(`${providerOf(provider).name} вернул непонятный список моделей`, response.status);
  }
}

export function preferredModel(models: ModelInfo[]): ModelInfo | undefined {
  const wanted = ["claude-sonnet-5-5", "claude-opus-5-5", "gpt-5", "gemini-2.5-flash", "deepseek-chat", "grok-4", "mistral-medium-latest", "openai/gpt-5", "anthropic/claude-sonnet-5-5"];
  for (const id of wanted) {
    const found = models.find((model) => model.id === id || withoutDate(model.id) === id);
    if (found) {
      return found;
    }
  }
  return models[0];
}

export function shortName(model: ModelInfo | undefined, ref: string): string {
  if (model?.name && model.name !== model.id) {
    return model.name.replace(/^Claude\s+/i, "");
  }
  const id = splitRef(ref).id;
  const claude = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d))?/);
  if (claude) {
    const family = claude[1][0].toUpperCase() + claude[1].slice(1);
    return `${family} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  }
  return id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
}
