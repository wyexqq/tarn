import { batch, createSignal } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";

import * as db from "./db";
import { applyStatusBar, secureGet, secureSet } from "./native";
import { PROVIDERS, fetchModels, modelRef, preferredModel, splitRef, type ModelInfo } from "./providers";
import type { Block } from "./stream";
import { effectiveTheme, setThemeChoice, type ThemeChoice } from "./theme";

export interface Attachment {
  id: string;
  kind: "image" | "pdf" | "text";
  name: string;
  mime: string;
  data: string;
  size: number;
  tokens: number;
  preview?: string;
}

export interface Step {
  blocks: Block[];
  results?: { id: string; content: string; isError: boolean }[];
}

export interface Message {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  at: number;
  text?: string;
  files?: Attachment[];
  steps?: Step[];
  model?: string;
  cost?: number;
  inTokens?: number;
  outTokens?: number;
  error?: string;
  stopped?: boolean;
  refused?: boolean;
  pending?: boolean;
}

export interface Compaction {
  upToMessageId: string;
  summary: string;
  saved: number;
  at: number;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  system: string;
  cost: number;
  lastInput: number;
  lastOutput: number;
  compaction?: Compaction;
}

export interface MemoryEntry {
  id: string;
  text: string;
  at: number;
}

export interface UsageRecord {
  at: number;
  model: string;
  cost: number;
  inTokens: number;
  outTokens: number;
  chatId: string;
}

export interface Settings {
  model: string;
  limit: number;
  theme: ThemeChoice;
  dictation: string;
}

export interface Toast {
  id: number;
  text: string;
  icon: string;
  error?: boolean;
}

interface State {
  ready: boolean;
  deviceId: string;
  keys: Record<string, string>;
  models: Record<string, ModelInfo[]>;
  settings: Settings;
  memory: MemoryEntry[];
  chats: Chat[];
  usage: UsageRecord[];
  currentId: string | null;
  messages: Message[];
  streamingId: string | null;
  compacting: boolean;
}

const DEFAULT_SETTINGS: Settings = { model: "", limit: 1_000_000, theme: "system", dictation: "ru-RU" };

export const [state, setState] = createStore<State>({
  ready: false,
  deviceId: "",
  keys: {},
  models: {},
  settings: { ...DEFAULT_SETTINGS },
  memory: [],
  chats: [],
  usage: [],
  currentId: null,
  messages: [],
  streamingId: null,
  compacting: false,
});

const [toasts, setToasts] = createSignal<Toast[]>([]);
export { toasts };
let toastSerial = 0;

export function showToast(text: string, kind: "ok" | "error" | string = "ok"): void {
  const id = ++toastSerial;
  const icon = kind === "error" ? "x" : kind === "ok" ? "check" : kind;
  setToasts([{ id, text, icon, error: kind === "error" }]);
  window.setTimeout(() => setToasts((list) => list.filter((toast) => toast.id !== id)), kind === "error" ? 3600 : 1900);
}

const [composerText, setComposerText] = createSignal("");
const [composerFiles, setComposerFiles] = createSignal<Attachment[]>([]);
export { composerFiles, composerText, setComposerFiles, setComposerText };

let sender: ((text: string) => boolean) | null = null;

export function registerSender(fn: (text: string) => boolean): void {
  sender = fn;
}

export async function sendMessage(text: string, _files: Attachment[] = []): Promise<boolean> {
  return sender ? sender(text) : false;
}

export function putIntoComposer(text: string): void {
  const current = composerText().trim();
  setComposerText(current ? `${current}\n${text}` : text);
  showToast("Добавлено в поле ввода");
}

export function currentChat(): Chat | undefined {
  return state.chats.find((chat) => chat.id === state.currentId);
}

export function chatById(id: string | null | undefined): Chat | undefined {
  return id ? state.chats.find((chat) => chat.id === id) : undefined;
}

export function allModels(): ModelInfo[] {
  return PROVIDERS.flatMap((provider) => (state.keys[provider.id] ? state.models[provider.id] ?? [] : []));
}

export function modelInfo(ref: string): ModelInfo | undefined {
  const { provider, id } = splitRef(ref);
  return state.models[provider]?.find((model) => model.id === id);
}

export function activeModel(): string {
  return currentChat()?.model || state.settings.model;
}

export function hasAnyKey(): boolean {
  return Object.values(state.keys).some(Boolean);
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  setState("settings", (settings) => ({ ...settings, ...patch }));
  if (patch.theme) {
    setThemeChoice(patch.theme);
    syncStatusBar();
  }
  await db.kvSet("settings", { ...state.settings });
}

export function syncStatusBar(): void {
  const dark = effectiveTheme() === "dark";
  applyStatusBar(dark, dark ? "#1a1918" : "#faf9f7");
}

export async function persistChat(chat: Chat): Promise<void> {
  await db.put("chats", JSON.parse(JSON.stringify(chat)) as Chat);
}

export async function persistMessage(message: Message): Promise<void> {
  const copy = JSON.parse(JSON.stringify(message)) as Message;
  delete copy.pending;
  await db.put("messages", copy);
}

export function upsertChat(chat: Chat): void {
  setState("chats", (chats) => {
    const others = chats.filter((item) => item.id !== chat.id);
    return [chat, ...others].sort((left, right) => right.updatedAt - left.updatedAt);
  });
}

export function patchChat(id: string, patch: Partial<Chat>): Chat | undefined {
  setState("chats", (chat) => chat.id === id, produce((chat: Chat) => Object.assign(chat, patch)));
  setState("chats", (chats) => [...chats].sort((left, right) => right.updatedAt - left.updatedAt));
  const updated = chatById(id);
  if (updated) {
    void persistChat(updated);
  }
  return updated;
}

let liveMessage: ((chatId: string) => Message | undefined) | null = null;

export function registerLive(fn: (chatId: string) => Message | undefined): void {
  liveMessage = fn;
}

export async function openChat(id: string | null): Promise<void> {
  if (!id) {
    batch(() => {
      setState("currentId", null);
      setState("messages", []);
    });
    return;
  }
  const messages = await db.getByChat<Message>(id);
  messages.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
  const live = liveMessage?.(id);
  if (live && !messages.some((message) => message.id === live.id)) {
    messages.push(JSON.parse(JSON.stringify(live)) as Message);
  }
  batch(() => {
    setState("currentId", id);
    setState("messages", reconcile(messages));
  });
}

export async function addUsage(record: UsageRecord): Promise<void> {
  setState("usage", (list) => [...list, record]);
  await db.kvSet("usage", JSON.parse(JSON.stringify(state.usage)));
}

export async function saveMemory(entries: MemoryEntry[]): Promise<void> {
  setState("memory", entries);
  await db.kvSet("memory", JSON.parse(JSON.stringify(entries)));
}

export async function loadModels(provider: string, key: string): Promise<ModelInfo[]> {
  const models = await fetchModels(provider, key, state.deviceId);
  setState("models", provider, models);
  await db.kvSet(`models:${provider}`, JSON.parse(JSON.stringify(models)));
  return models;
}

export async function saveKey(provider: string, key: string): Promise<ModelInfo[]> {
  const trimmed = key.trim();
  const models = await loadModels(provider, trimmed);
  await secureSet(`key:${provider}`, trimmed);
  setState("keys", provider, trimmed);
  if (!state.settings.model || !modelInfo(state.settings.model)) {
    const preferred = preferredModel(models);
    if (preferred) {
      await saveSettings({ model: modelRef(preferred) });
    }
  }
  return models;
}

export async function removeKey(provider: string): Promise<void> {
  await secureSet(`key:${provider}`, null);
  setState("keys", provider, "");
  if (splitRef(state.settings.model).provider === provider) {
    const next = allModels()[0];
    await saveSettings({ model: next ? modelRef(next) : "" });
  }
}

export async function refreshModels(): Promise<void> {
  await Promise.all(
    PROVIDERS.filter((provider) => state.keys[provider.id]).map((provider) =>
      loadModels(provider.id, state.keys[provider.id]).catch(() => undefined),
    ),
  );
}

export async function wipeEverything(): Promise<void> {
  await db.wipeAll();
  await Promise.all(PROVIDERS.map((provider) => secureSet(`key:${provider.id}`, null)));
  batch(() => {
    setState("keys", reconcile({}));
    setState("models", reconcile({}));
    setState("settings", { ...DEFAULT_SETTINGS });
    setState("memory", []);
    setState("chats", []);
    setState("usage", []);
    setState("currentId", null);
    setState("messages", []);
  });
  setThemeChoice("system");
  setComposerText("");
  setComposerFiles([]);
  await db.kvSet("deviceId", state.deviceId);
}

export async function boot(): Promise<void> {
  let deviceId = await db.kvGet<string>("deviceId");
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    await db.kvSet("deviceId", deviceId);
  }
  const settings = { ...DEFAULT_SETTINGS, ...((await db.kvGet<Settings>("settings")) ?? {}) };
  const memory = (await db.kvGet<MemoryEntry[]>("memory")) ?? [];
  const usage = (await db.kvGet<UsageRecord[]>("usage")) ?? [];
  const chats = await db.getAll<Chat>("chats");
  chats.sort((left, right) => right.updatedAt - left.updatedAt);
  const keys: Record<string, string> = {};
  const models: Record<string, ModelInfo[]> = {};
  for (const provider of PROVIDERS) {
    const key = await secureGet(`key:${provider.id}`);
    if (key) {
      keys[provider.id] = key;
      models[provider.id] = (await db.kvGet<ModelInfo[]>(`models:${provider.id}`)) ?? [];
    }
  }
  setThemeChoice(settings.theme);
  batch(() => {
    setState({ deviceId, settings, memory, usage, chats, keys, models, ready: true });
  });
  syncStatusBar();
  void refreshModels();
}
