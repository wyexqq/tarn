import { batch } from "solid-js";
import { reconcile } from "solid-js/store";

import * as db from "./db";
import { estimateTokens, titleFrom } from "./format";
import { costOf, knownWindow, providerOf, splitRef } from "./providers";
import {
  addUsage,
  chatById,
  modelInfo,
  openChat,
  patchChat,
  persistChat,
  persistMessage,
  registerLive,
  saveMemory,
  setState,
  showToast,
  state,
  upsertChat,
  type Attachment,
  type Chat,
  type Message,
  type Step,
} from "./store";
import { Assembler, ThinkingMismatch, streamCompletion, type Block, type WireMessage } from "./stream";
import { ALL_TOOLS, TOOL_FORGET, TOOL_REMEMBER, TOOL_WIDGET, checkWidget, readArgument } from "./tools";

const MAX_STEPS = 12;
const COMPACT_SHARE = 0.9;
const SUMMARY_INSTRUCTION =
  "Сожми разговор ниже в подробное содержание, по которому его можно продолжить без исходного текста. Сохрани: что просил пользователь, его предпочтения и замечания дословно, принятые решения, ошибки и как они решены, что сделано и что осталось. Если в начале дано содержание более ранней части, перенеси его в новое содержание, ничего важного не теряя. Пиши на языке разговора. Ответь только содержанием.";
const SUMMARY_PREFIX = "Содержание начала этого разговора, сжатое из-за длины:\n\n";
const TOOLS_TOKENS = estimateTokens(JSON.stringify(ALL_TOOLS));

let controller: AbortController | null = null;
let chatCreated: ((id: string) => void) | null = null;

export function onChatCreated(fn: (id: string) => void): void {
  chatCreated = fn;
}

export function baseSystem(): string {
  const date = new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
  const sections = [
    `Ты помощник в мобильном приложении Tarn. Пользователь пишет с телефона. Сегодня ${date}. Отвечай на языке пользователя, по делу, форматируй Markdown. Таблицы делай узкими, код в блоках с указанием языка.`,
  ];
  if (state.memory.length > 0) {
    sections.push(`Память о пользователе из прошлых чатов:\n${state.memory.map((entry) => `- ${entry.text}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

export function fileTokens(file: Attachment): number {
  return file.tokens;
}

export function windowOf(ref: string): number {
  const info = modelInfo(ref);
  return info?.maxInput ?? knownWindow(splitRef(ref).id) ?? 128_000;
}

export function effectiveLimit(ref: string): number {
  return Math.min(state.settings.limit, windowOf(ref));
}

function sanitizeToolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "tool";
}

function sentMessages(chat: Chat, messages: Message[]): Message[] {
  if (!chat.compaction) {
    return messages;
  }
  const index = messages.findIndex((message) => message.id === chat.compaction?.upToMessageId);
  return index < 0 ? messages : messages.slice(index + 1);
}

function stepWire(step: Step, closeOpenTools: boolean): WireMessage[] {
  const blocks: Block[] = step.blocks
    .filter((block) => !(block.type === "text" && !block.text))
    .map((block) => (block.type === "tool" ? { ...block, id: sanitizeToolId(block.id) } : block));
  const tools = blocks.filter((block): block is Extract<Block, { type: "tool" }> => block.type === "tool");
  const visible = blocks.filter((block) => block.type === "text" || block.type === "tool");
  if (visible.length === 0) {
    return [];
  }
  const wire: WireMessage[] = [{ role: "assistant", blocks }];
  if (tools.length > 0) {
    const results = tools.map((tool) => {
      const found = step.results?.find((result) => sanitizeToolId(result.id) === tool.id);
      return found ? { ...found, id: tool.id } : { id: tool.id, content: "Прервано пользователем", isError: true };
    });
    if (step.results || closeOpenTools) {
      wire.push({ role: "user", toolResults: results });
    }
  }
  return wire;
}

export function buildWire(chat: Chat, messages: Message[], stripThinking = false): WireMessage[] {
  const wire: WireMessage[] = [];
  if (chat.compaction) {
    wire.push({ role: "user", text: SUMMARY_PREFIX + chat.compaction.summary });
  }
  const list = sentMessages(chat, messages);
  list.forEach((message, index) => {
    if (message.role === "user") {
      wire.push({ role: "user", text: message.text ?? "", files: (message.files ?? []).map((file) => ({ kind: file.kind, name: file.name, mime: file.mime, data: file.data })) });
      return;
    }
    const steps = message.steps ?? [];
    steps.forEach((step, stepIndex) => {
      const isLastOverall = index === list.length - 1 && stepIndex === steps.length - 1;
      wire.push(...stepWire(step, !isLastOverall || !message.pending));
    });
  });
  if (stripThinking) {
    for (const item of wire) {
      if (item.blocks) {
        item.blocks = item.blocks.filter((block) => block.type !== "thinking" && block.type !== "redacted");
      }
    }
  }
  return wire;
}

export interface ContextParts {
  used: number;
  limit: number;
  instructions: number;
  messages: number;
  files: number;
  compactAt: number;
}

export function contextOf(chat: Chat | undefined, messages: Message[], ref: string): ContextParts {
  const limit = effectiveLimit(ref);
  const system = chat?.system ?? baseSystem();
  const instructions = estimateTokens(system) + TOOLS_TOKENS;
  const list = chat ? sentMessages(chat, messages) : [];
  const files = list.reduce((sum, message) => sum + (message.files ?? []).reduce((acc, file) => acc + fileTokens(file), 0), 0);
  const estimatedMessages =
    list.reduce((sum, message) => {
      if (message.role === "user") return sum + estimateTokens(message.text ?? "");
      return sum + (message.steps ?? []).reduce((acc, step) => acc + step.blocks.reduce((inner, block) => inner + estimateTokens(block.type === "tool" ? block.input : block.type === "redacted" ? "" : block.text), 0), 0);
    }, 0) + (chat?.compaction ? estimateTokens(chat.compaction.summary) : 0);
  const measured = chat && chat.lastInput > 0 ? chat.lastInput + chat.lastOutput : 0;
  const used = Math.max(measured, instructions + files + estimatedMessages);
  return { used, limit, instructions, files, messages: Math.max(0, used - instructions - files), compactAt: Math.round(limit * COMPACT_SHARE) };
}

interface Run {
  chatId: string;
  history: Message[];
  message: Message;
}

const runs = new Map<string, Run>();

registerLive((chatId) => runs.get(chatId)?.message);

function mutate(run: Run, change: (message: Message) => void): void {
  change(run.message);
  const copy = JSON.parse(JSON.stringify(run.message)) as Message;
  setState("messages", (message) => message.id === run.message.id, reconcile(copy));
}

async function runTool(block: Extract<Block, { type: "tool" }>): Promise<{ content: string; isError: boolean }> {
  if (block.name === TOOL_WIDGET) {
    const verdict = checkWidget(block.input);
    return { content: verdict.message, isError: !verdict.ok };
  }
  if (block.name === TOOL_REMEMBER) {
    const text = readArgument(block.input, "text");
    if (!text) return { content: "Пустая запись", isError: true };
    await saveMemory([...state.memory, { id: db.newId(), text: text.slice(0, 500), at: Date.now() }]);
    return { content: "Записано в память", isError: false };
  }
  if (block.name === TOOL_FORGET) {
    const fragment = readArgument(block.input, "fragment").toLowerCase();
    if (!fragment) return { content: "Пустой фрагмент", isError: true };
    const kept = state.memory.filter((entry) => !entry.text.toLowerCase().includes(fragment));
    const removed = state.memory.length - kept.length;
    await saveMemory(kept);
    return { content: removed > 0 ? `Удалено записей: ${removed}` : "Ничего не нашлось", isError: false };
  }
  return { content: `Инструмента ${block.name} нет`, isError: true };
}

interface StepUsage {
  input: number;
  output: number;
  stop: string;
}

async function streamStep(chat: Chat, run: Run, signal: AbortSignal, stripThinking: boolean): Promise<{ assembler: Assembler; usage: StepUsage }> {
  const { provider, id } = splitRef(chat.model);
  const key = state.keys[provider];
  if (!key) {
    throw new Error(`Нет ключа ${providerOf(provider).name}. Добавь его в настройках`);
  }
  const assembler = new Assembler();
  const usage: StepUsage = { input: 0, output: 0, stop: "" };
  const stepIndex = (run.message.steps?.length ?? 1) - 1;
  let frame = 0;
  const flush = () => {
    frame = 0;
    const blocks = JSON.parse(JSON.stringify(assembler.blocks)) as Block[];
    mutate(run, (message) => {
      if (message.steps?.[stepIndex]) {
        message.steps[stepIndex].blocks = blocks;
      }
    });
  };
  const history = buildWire(chat, [...run.history, run.message], stripThinking);
  await streamCompletion({
    provider,
    key,
    deviceId: state.deviceId,
    model: id,
    system: chat.system,
    messages: history,
    tools: ALL_TOOLS,
    maxOutput: modelInfo(chat.model)?.maxOutput ?? null,
    signal,
    onEvent: (event) => {
      if (event.kind === "inputTokens") usage.input = Math.max(usage.input, event.tokens);
      else if (event.kind === "outputTokens") usage.output = Math.max(usage.output, event.tokens);
      else if (event.kind === "stop") usage.stop = event.reason;
      else {
        assembler.accept(event);
        if (!frame) frame = requestAnimationFrame(flush);
      }
    },
  });
  if (frame) cancelAnimationFrame(frame);
  flush();
  return { assembler, usage };
}

async function generate(chatId: string, assistant: Message, history: Message[]): Promise<void> {
  const local = new AbortController();
  controller = local;
  const run: Run = { chatId, history, message: JSON.parse(JSON.stringify(assistant)) as Message };
  runs.set(chatId, run);
  const updateMessage = (_id: string, change: (message: Message) => void) => mutate(run, change);
  const messageId = assistant.id;
  setState("streamingId", messageId);
  let totalIn = 0;
  let totalOut = 0;
  let cost = 0;
  let lastInput = 0;
  let stripped = false;
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const chat = chatById(chatId);
      if (!chat) return;
      updateMessage(messageId, (message) => {
        message.steps = [...(message.steps ?? []), { blocks: [] }];
      });
      let outcome: Awaited<ReturnType<typeof streamStep>>;
      try {
        outcome = await streamStep(chat, run, local.signal, stripped);
      } catch (error) {
        if (error instanceof ThinkingMismatch && !stripped) {
          stripped = true;
          updateMessage(messageId, (message) => {
            message.steps = message.steps?.slice(0, -1);
          });
          step--;
          continue;
        }
        throw error;
      }
      const { assembler, usage } = outcome;
      totalIn += usage.input;
      totalOut += usage.output;
      lastInput = usage.input;
      cost += costOf(modelInfo(chat.model), splitRef(chat.model).id, usage.input, usage.output) ?? 0;
      if (usage.stop === "refusal") {
        updateMessage(messageId, (message) => {
          message.refused = true;
        });
        break;
      }
      const tools = assembler.tools();
      if (tools.length === 0 || local.signal.aborted) {
        break;
      }
      const results: { id: string; content: string; isError: boolean }[] = [];
      for (const tool of tools) {
        results.push({ id: tool.id, ...(await runTool(tool)) });
      }
      updateMessage(messageId, (message) => {
        const steps = message.steps ?? [];
        if (steps.length > 0) steps[steps.length - 1].results = results;
      });
      if (step === MAX_STEPS - 1) {
        updateMessage(messageId, (message) => {
          message.error = "Модель сделала слишком много шагов подряд и остановлена";
        });
      }
    }
  } catch (error) {
    if (local.signal.aborted) {
      updateMessage(messageId, (message) => {
        message.stopped = true;
      });
    } else {
      updateMessage(messageId, (message) => {
        message.error = error instanceof Error ? error.message : String(error);
      });
    }
  } finally {
    if (local.signal.aborted) {
      updateMessage(messageId, (message) => {
        message.stopped = true;
      });
    }
    const chat = chatById(chatId);
    updateMessage(messageId, (message) => {
      message.pending = false;
      message.inTokens = totalIn;
      message.outTokens = totalOut;
      message.cost = cost;
      if (message.steps) {
        message.steps = message.steps.filter((step, index, all) => step.blocks.length > 0 || index === all.length - 1);
      }
    });
    runs.delete(chatId);
    const finished = run.message;
    if (chatById(chatId)) await persistMessage(finished);
    if (chat && chatById(chatId)) {
      patchChat(chatId, {
        cost: chat.cost + cost,
        updatedAt: Date.now(),
        lastInput: lastInput || chat.lastInput,
        lastOutput: totalOut ? (finished?.outTokens ?? 0) : chat.lastOutput,
      });
      if (cost > 0 || totalIn > 0) {
        await addUsage({ at: Date.now(), model: chat.model, cost, inTokens: totalIn, outTokens: totalOut, chatId });
      }
    }
    if (controller === local) controller = null;
    setState("streamingId", null);
  }
}

function transcriptOf(messages: Message[]): string[] {
  return messages.map((message) => {
    if (message.role === "user") {
      const files = (message.files ?? []).map((file) => `[вложение ${file.name}]`).join(" ");
      return `Пользователь: ${message.text ?? ""}${files ? ` ${files}` : ""}`;
    }
    const parts = (message.steps ?? []).flatMap((step) =>
      step.blocks.map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "tool") return block.name === TOOL_WIDGET ? `[показан виджет «${readArgument(block.input, "title")}»]` : `[${block.name}: ${block.input.slice(0, 300)}]`;
        return "";
      }),
    );
    return `Ассистент: ${parts.filter(Boolean).join("\n")}`;
  });
}

async function summarize(chat: Chat, text: string, signal: AbortSignal): Promise<{ summary: string; cost: number; input: number; output: number }> {
  const { provider, id } = splitRef(chat.model);
  const key = state.keys[provider];
  if (!key) throw new Error(`Нет ключа ${providerOf(provider).name}`);
  const assembler = new Assembler();
  let input = 0;
  let output = 0;
  await streamCompletion(
    {
      provider,
      key,
      deviceId: state.deviceId,
      model: id,
      system: SUMMARY_INSTRUCTION,
      messages: [{ role: "user", text }],
      tools: [],
      maxOutput: 16_000,
      signal,
      onEvent: (event) => {
        if (event.kind === "inputTokens") input = Math.max(input, event.tokens);
        else if (event.kind === "outputTokens") output = Math.max(output, event.tokens);
        else assembler.accept(event);
      },
    },
    false,
  );
  const summary = assembler.blocks.filter((block) => block.type === "text").map((block) => (block as { text: string }).text).join("").trim();
  if (!summary) throw new Error("Модель не вернула содержание");
  return { summary, cost: costOf(modelInfo(chat.model), id, input, output) ?? 0, input, output };
}

export async function compactChat(chatId: string, upToMessageId?: string): Promise<boolean> {
  const chat = chatById(chatId);
  if (!chat || state.compacting) return false;
  const all = state.currentId === chatId ? [...state.messages] : (await db.getByChat<Message>(chatId)).sort((a, b) => a.at - b.at);
  const lastIndex = upToMessageId ? all.findIndex((message) => message.id === upToMessageId) : all.length - 1;
  const already = chat.compaction ? all.findIndex((message) => message.id === chat.compaction?.upToMessageId) : -1;
  const toSummarize = all.slice(already + 1, lastIndex + 1).filter((message) => !message.pending);
  if (toSummarize.length === 0) {
    showToast("Сжимать пока нечего", "compress");
    return false;
  }
  const before = contextOf(chat, all, chat.model).used;
  const window = windowOf(chat.model);
  const pieceChars = Math.max(20_000, Math.min(70_000, Math.round(window * 0.6)) * 3);
  const entries = transcriptOf(toSummarize);
  const pieces: string[] = [];
  let current = "";
  for (const entry of entries) {
    const parts = entry.length > pieceChars ? entry.match(new RegExp(`[\\s\\S]{1,${pieceChars}}`, "g")) ?? [] : [entry];
    for (const part of parts) {
      if (current && current.length + part.length + 2 > pieceChars) {
        pieces.push(current);
        current = "";
      }
      current = current ? `${current}\n\n${part}` : part;
    }
  }
  if (current) pieces.push(current);
  setState("compacting", true);
  const local = new AbortController();
  try {
    let summary = chat.compaction?.summary ?? "";
    let spent = 0;
    for (const piece of pieces) {
      const request = summary ? `Содержание более ранней части:\n${summary}\n\nПродолжение разговора:\n${piece}` : piece;
      const result = await summarize(chat, request, local.signal);
      summary = result.summary;
      spent += result.cost;
      await addUsage({ at: Date.now(), model: chat.model, cost: result.cost, inTokens: result.input, outTokens: result.output, chatId });
    }
    const upTo = toSummarize[toSummarize.length - 1].id;
    const after = estimateTokens(chat.system) + TOOLS_TOKENS + estimateTokens(summary);
    patchChat(chatId, {
      compaction: { upToMessageId: upTo, summary, saved: Math.max(0, before - after), at: Date.now() },
      cost: chat.cost + spent,
      lastInput: 0,
      lastOutput: 0,
    });
    return true;
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
    return false;
  } finally {
    setState("compacting", false);
  }
}

async function createChat(text: string, files: Attachment[]): Promise<Chat> {
  const now = Date.now();
  const chat: Chat = {
    id: db.newId(),
    title: titleFrom(text || files[0]?.name || "Новый чат"),
    createdAt: now,
    updatedAt: now,
    model: state.settings.model,
    system: baseSystem(),
    cost: 0,
    lastInput: 0,
    lastOutput: 0,
  };
  upsertChat(chat);
  await persistChat(chat);
  await openChat(chat.id);
  chatCreated?.(chat.id);
  return chat;
}

export function isBusy(): boolean {
  return state.streamingId !== null || state.compacting;
}

export async function send(text: string, files: Attachment[]): Promise<void> {
  if (isBusy()) return;
  const trimmed = text.trim();
  if (!trimmed && files.length === 0) return;
  if (!state.settings.model && !state.currentId) {
    showToast("Сначала добавь ключ и выбери модель", "error");
    return;
  }
  let chat = state.currentId ? chatById(state.currentId) : undefined;
  if (!chat) {
    chat = await createChat(trimmed, files);
  }
  const chatId = chat.id;
  const incoming = estimateTokens(trimmed) + files.reduce((sum, file) => sum + file.tokens, 0);
  const context = contextOf(chat, state.messages, chat.model);
  if (state.messages.length >= 2 && context.used + incoming > context.compactAt) {
    showToast("Чат длинный, сжимаю начало", "compress");
    await compactChat(chatId);
  }
  const userMessage: Message = { id: db.newId(), chatId, role: "user", at: Date.now(), text: trimmed, files };
  const assistant: Message = { id: db.newId(), chatId, role: "assistant", at: Date.now() + 1, steps: [], model: chatById(chatId)?.model, pending: true };
  const history = [...state.messages.filter((message) => message.chatId === chatId), userMessage];
  batch(() => {
    setState("messages", (list) => [...list, userMessage, assistant]);
  });
  await persistMessage(userMessage);
  patchChat(chatId, { updatedAt: Date.now() });
  await generate(chatId, assistant, history);
}

export function stop(): void {
  controller?.abort();
}

export async function regenerate(messageId?: string, model?: string): Promise<void> {
  const chatId = state.currentId;
  if (!chatId || isBusy()) return;
  const index = messageId ? state.messages.findIndex((message) => message.id === messageId) : state.messages.length - 1;
  if (index < 0) return;
  let cut = index;
  while (cut >= 0 && state.messages[cut].role !== "user") cut--;
  if (cut < 0) return;
  const removed = state.messages.slice(cut + 1);
  if (model) patchChat(chatId, { model });
  const chat = chatById(chatId);
  if (chat?.compaction && removed.some((message) => message.id === chat.compaction?.upToMessageId)) {
    patchChat(chatId, { compaction: undefined, lastInput: 0, lastOutput: 0 });
  }
  const assistant: Message = { id: db.newId(), chatId, role: "assistant", at: Date.now(), steps: [], model: chatById(chatId)?.model, pending: true };
  const history = state.messages.slice(0, cut + 1).filter((message) => message.chatId === chatId);
  setState("messages", (list) => [...list.slice(0, cut + 1), assistant]);
  await Promise.all(removed.map((message) => db.remove("messages", message.id)));
  await generate(chatId, assistant, history);
}

export async function forkChat(chatId: string, upToMessageId?: string): Promise<string | null> {
  const source = chatById(chatId);
  if (!source) return null;
  const messages = (await db.getByChat<Message>(chatId)).sort((a, b) => a.at - b.at);
  const end = upToMessageId ? messages.findIndex((message) => message.id === upToMessageId) : messages.length - 1;
  const kept = messages.slice(0, end + 1);
  const now = Date.now();
  const fork: Chat = { ...JSON.parse(JSON.stringify(source)), id: db.newId(), title: `${source.title} (форк)`, createdAt: now, updatedAt: now, cost: 0 };
  if (fork.compaction && !kept.some((message) => message.id === fork.compaction?.upToMessageId)) {
    fork.compaction = undefined;
  }
  const idMap = new Map<string, string>();
  const copies = kept.map((message) => {
    const id = db.newId();
    idMap.set(message.id, id);
    return { ...JSON.parse(JSON.stringify(message)), id, chatId: fork.id } as Message;
  });
  if (fork.compaction) {
    fork.compaction.upToMessageId = idMap.get(fork.compaction.upToMessageId) ?? fork.compaction.upToMessageId;
  }
  if (upToMessageId) {
    fork.lastInput = 0;
    fork.lastOutput = 0;
  }
  await db.putMany("messages", copies);
  await persistChat(fork);
  upsertChat(fork);
  return fork.id;
}

export async function deleteChat(chatId: string): Promise<void> {
  if (state.currentId === chatId) {
    stop();
    await openChat(null);
  }
  setState("chats", (chats) => chats.filter((chat) => chat.id !== chatId));
  await db.remove("chats", chatId);
  await db.removeChatMessages(chatId);
}

export async function chatMarkdown(chatId: string): Promise<string> {
  const chat = chatById(chatId);
  const messages = (await db.getByChat<Message>(chatId)).sort((a, b) => a.at - b.at);
  const lines = [`# ${chat?.title ?? "Чат"}`, ""];
  for (const message of messages) {
    if (message.role === "user") {
      lines.push("**Я:**", "", message.text ?? "", "");
    } else {
      const text = (message.steps ?? [])
        .flatMap((step) => step.blocks.map((block) => (block.type === "text" ? block.text : block.type === "tool" && block.name === TOOL_WIDGET ? `_[виджет «${readArgument(block.input, "title")}»]_` : "")))
        .filter(Boolean)
        .join("\n\n");
      lines.push(`**${message.model ? splitRef(message.model).id : "Ответ"}:**`, "", text, "");
    }
  }
  return lines.join("\n").trim() + "\n";
}

export async function renameChat(chatId: string, title: string): Promise<void> {
  patchChat(chatId, { title: title.trim().slice(0, 120) || "Без названия" });
}

export function messageText(message: Message): string {
  if (message.role === "user") return message.text ?? "";
  return (message.steps ?? []).flatMap((step) => step.blocks.filter((block) => block.type === "text").map((block) => (block as { text: string }).text)).join("\n\n").trim();
}
