import { describeFailure, providerOf, relayHeaders, relayUrl, RelayError } from "./providers";

export type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string; signature?: string }
  | { type: "redacted"; data: string }
  | { type: "tool"; id: string; name: string; input: string; extra?: unknown };

export interface WireFile {
  kind: "image" | "pdf" | "text";
  name: string;
  mime: string;
  data: string;
}

export interface WireMessage {
  role: "user" | "assistant";
  text?: string;
  files?: WireFile[];
  blocks?: Block[];
  toolResults?: { id: string; content: string; isError: boolean }[];
}

export interface ToolSpec {
  name: string;
  description: string;
  schema: unknown;
}

export type StreamEvent =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "signature"; signature: string }
  | { kind: "redacted"; data: string }
  | { kind: "toolStart"; index: number; id: string; name: string; extra?: unknown }
  | { kind: "toolInput"; index: number; json: string }
  | { kind: "stop"; reason: string }
  | { kind: "inputTokens"; tokens: number }
  | { kind: "outputTokens"; tokens: number };

export interface StreamRequest {
  provider: string;
  key: string;
  deviceId: string;
  model: string;
  system: string;
  messages: WireMessage[];
  tools: ToolSpec[];
  maxOutput: number | null;
  signal: AbortSignal;
  onEvent: (event: StreamEvent) => void;
}

const MAX_OUTPUT = 32_000;

export function supportsAdaptiveThinking(model: string): boolean {
  const id = model.toLowerCase();
  if (/haiku-4|claude-3|sonnet-4-5|opus-4-5|opus-4-1|opus-4-0|sonnet-4-0|opus-4$|sonnet-4$|opus-4-2025|sonnet-4-2025/.test(id)) {
    return false;
  }
  return /claude-(opus|sonnet|haiku|fable|mythos)-(\d)/.test(id);
}

function anthropicContent(message: WireMessage): unknown[] {
  if (message.blocks) {
    return message.blocks.flatMap((block): unknown[] => {
      if (block.type === "text") {
        return block.text ? [{ type: "text", text: block.text }] : [];
      }
      if (block.type === "thinking") {
        return block.signature ? [{ type: "thinking", thinking: block.text, signature: block.signature }] : [];
      }
      if (block.type === "redacted") {
        return [{ type: "redacted_thinking", data: block.data }];
      }
      let input: unknown = {};
      try {
        input = block.input ? JSON.parse(block.input) : {};
      } catch {
        input = {};
      }
      return [{ type: "tool_use", id: block.id, name: block.name, input }];
    });
  }
  if (message.toolResults) {
    return message.toolResults.map((result) => ({ type: "tool_result", tool_use_id: result.id, content: result.content, is_error: result.isError }));
  }
  const content: unknown[] = [];
  for (const file of message.files ?? []) {
    if (file.kind === "image") {
      content.push({ type: "image", source: { type: "base64", media_type: file.mime, data: file.data } });
    } else if (file.kind === "pdf") {
      content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: file.data }, title: file.name });
    } else {
      content.push({ type: "text", text: `Файл ${file.name}:\n${file.data}` });
    }
  }
  if (message.text) {
    content.push({ type: "text", text: message.text });
  }
  return content;
}

export function anthropicBody(request: Omit<StreamRequest, "onEvent" | "signal" | "key" | "deviceId">, withThinking: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: Math.min(request.maxOutput ?? MAX_OUTPUT, MAX_OUTPUT),
    stream: true,
    messages: request.messages.map((message) => ({ role: message.role, content: anthropicContent(message) })),
  };
  if (request.system) {
    body.system = request.system;
  }
  if (withThinking && supportsAdaptiveThinking(request.model)) {
    body.thinking = { type: "adaptive", display: "summarized" };
  }
  if (request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.schema }));
  }
  return body;
}

function openaiUser(message: WireMessage): unknown {
  const files = message.files ?? [];
  if (files.length === 0) {
    return { role: "user", content: message.text ?? "" };
  }
  const content: unknown[] = [];
  for (const file of files) {
    if (file.kind === "image") {
      content.push({ type: "image_url", image_url: { url: `data:${file.mime};base64,${file.data}` } });
    } else if (file.kind === "pdf") {
      content.push({ type: "file", file: { filename: file.name, file_data: `data:application/pdf;base64,${file.data}` } });
    } else {
      content.push({ type: "text", text: `Файл ${file.name}:\n${file.data}` });
    }
  }
  if (message.text) {
    content.push({ type: "text", text: message.text });
  }
  return { role: "user", content };
}

export function openaiBody(provider: string, request: Omit<StreamRequest, "onEvent" | "signal" | "key" | "deviceId">, includeUsage: boolean): Record<string, unknown> {
  const messages: unknown[] = [];
  if (request.system) {
    messages.push({ role: "system", content: request.system });
  }
  for (const message of request.messages) {
    if (message.blocks) {
      let text = "";
      let reasoning = "";
      const calls: unknown[] = [];
      for (const block of message.blocks) {
        if (block.type === "text") text += block.text;
        if (block.type === "thinking") reasoning += block.text;
        if (block.type === "tool") {
          const call: Record<string, unknown> = { id: block.id, type: "function", function: { name: block.name, arguments: block.input || "{}" } };
          if (block.extra !== undefined) {
            call.extra_content = block.extra;
          }
          calls.push(call);
        }
      }
      const wire: Record<string, unknown> = { role: "assistant", content: text || null };
      if (calls.length > 0) {
        wire.tool_calls = calls;
      }
      if (provider === "deepseek" && reasoning) {
        wire.reasoning_content = reasoning;
      }
      messages.push(wire);
    } else if (message.toolResults) {
      for (const result of message.toolResults) {
        messages.push({ role: "tool", tool_call_id: result.id, content: result.content });
      }
    } else {
      messages.push(openaiUser(message));
    }
  }
  const body: Record<string, unknown> = { model: request.model, stream: true, messages };
  if (includeUsage) {
    body.stream_options = { include_usage: true };
  }
  if (request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.schema } }));
  }
  return body;
}

export function parseAnthropicEvent(data: string): StreamEvent[] | Error {
  let value: Record<string, any>;
  try {
    value = JSON.parse(data);
  } catch {
    return [];
  }
  const events: StreamEvent[] = [];
  switch (value.type) {
    case "message_start": {
      const usage = value.message?.usage ?? {};
      events.push({ kind: "inputTokens", tokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) });
      break;
    }
    case "content_block_start": {
      const block = value.content_block ?? {};
      if (block.type === "tool_use") {
        events.push({ kind: "toolStart", index: value.index ?? 0, id: block.id ?? "", name: block.name ?? "" });
      } else if (block.type === "redacted_thinking" && block.data) {
        events.push({ kind: "redacted", data: block.data });
      } else if (block.type === "thinking") {
        events.push({ kind: "thinking", text: block.thinking ?? "" });
      }
      break;
    }
    case "content_block_delta": {
      const delta = value.delta ?? {};
      if (delta.type === "text_delta" && delta.text) events.push({ kind: "text", text: delta.text });
      if (delta.type === "thinking_delta" && delta.thinking) events.push({ kind: "thinking", text: delta.thinking });
      if (delta.type === "signature_delta" && delta.signature) events.push({ kind: "signature", signature: delta.signature });
      if (delta.type === "input_json_delta" && delta.partial_json) events.push({ kind: "toolInput", index: value.index ?? 0, json: delta.partial_json });
      break;
    }
    case "message_delta": {
      if (value.delta?.stop_reason) events.push({ kind: "stop", reason: value.delta.stop_reason });
      if (typeof value.usage?.output_tokens === "number") events.push({ kind: "outputTokens", tokens: value.usage.output_tokens });
      break;
    }
    case "error":
      return new Error(value.error?.type === "overloaded_error" ? "Модель сейчас перегружена. Попробуй ещё раз" : value.error?.message ?? "Неизвестная ошибка");
  }
  return events;
}

export function parseOpenAIChunk(data: string): StreamEvent[] | Error {
  let value: Record<string, any>;
  try {
    value = JSON.parse(data);
  } catch {
    return [];
  }
  if (value.error) {
    return new Error(value.error.message ?? String(value.error));
  }
  const events: StreamEvent[] = [];
  const choice = value.choices?.[0];
  const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
  if (typeof reasoning === "string" && reasoning) events.push({ kind: "thinking", text: reasoning });
  if (typeof choice?.delta?.content === "string" && choice.delta.content) events.push({ kind: "text", text: choice.delta.content });
  for (const call of choice?.delta?.tool_calls ?? []) {
    const index = call.index ?? 0;
    if (call.function?.name) events.push({ kind: "toolStart", index, id: call.id ?? `call_${index}`, name: call.function.name, extra: call.extra_content });
    if (call.function?.arguments) events.push({ kind: "toolInput", index, json: call.function.arguments });
  }
  if (choice?.finish_reason) events.push({ kind: "stop", reason: choice.finish_reason });
  if (typeof value.usage?.prompt_tokens === "number") events.push({ kind: "inputTokens", tokens: value.usage.prompt_tokens });
  if (typeof value.usage?.completion_tokens === "number") events.push({ kind: "outputTokens", tokens: value.usage.completion_tokens });
  return events;
}

async function post(request: StreamRequest, body: Record<string, unknown>, path: string): Promise<Response> {
  try {
    return await fetch(relayUrl(request.provider, path), {
      method: "POST",
      headers: { ...relayHeaders(request.provider, request.key, request.deviceId), "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal.aborted) {
      throw error;
    }
    throw new RelayError("Нет связи с сервером Tarn. Проверь интернет", null);
  }
}

export class ThinkingMismatch extends Error {}

export async function streamCompletion(request: StreamRequest, withThinking = true): Promise<void> {
  const provider = providerOf(request.provider);
  const isAnthropic = provider.protocol === "anthropic";
  const path = isAnthropic ? "messages" : "chat/completions";
  let response = await post(request, isAnthropic ? anthropicBody(request, withThinking) : openaiBody(request.provider, request, true), path);
  if (!isAnthropic && response.status === 400) {
    const text = await response.text();
    if (!text.includes("stream_options")) {
      throw new RelayError(describeFailure(400, text, provider.name), 400);
    }
    response = await post(request, openaiBody(request.provider, request, false), path);
  }
  if (!response.ok) {
    const text = await response.text();
    if (isAnthropic && response.status === 400 && /Invalid `signature`|bound to a different conversation|thinking/.test(text) && /signature|thinking block/i.test(text)) {
      throw new ThinkingMismatch(text);
    }
    throw new RelayError(describeFailure(response.status, text, provider.name), response.status);
  }
  if (!response.body) {
    throw new RelayError("Пустой ответ", response.status);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (error) {
      if (request.signal.aborted) {
        return;
      }
      throw new RelayError(`Соединение с ${provider.name} оборвалось`, null);
    }
    if (chunk.done) {
      break;
    }
    pending += decoder.decode(chunk.value, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      const line = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
      if (!line.startsWith("data:")) {
        continue;
      }
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") {
        continue;
      }
      const parsed = isAnthropic ? parseAnthropicEvent(data) : parseOpenAIChunk(data);
      if (parsed instanceof Error) {
        throw new RelayError(`${provider.name}: ${parsed.message}`, null);
      }
      parsed.forEach(request.onEvent);
    }
  }
}

export class Assembler {
  blocks: Block[] = [];
  private toolAt = new Map<number, number>();

  accept(event: StreamEvent): void {
    const last = this.blocks[this.blocks.length - 1];
    switch (event.kind) {
      case "text":
        if (last?.type === "text") last.text += event.text;
        else this.blocks.push({ type: "text", text: event.text });
        break;
      case "thinking":
        if (last?.type === "thinking" && !last.signature) last.text += event.text;
        else this.blocks.push({ type: "thinking", text: event.text });
        break;
      case "signature":
        if (last?.type === "thinking") last.signature = event.signature;
        else this.blocks.push({ type: "thinking", text: "", signature: event.signature });
        break;
      case "redacted":
        this.blocks.push({ type: "redacted", data: event.data });
        break;
      case "toolStart":
        this.toolAt.set(event.index, this.blocks.length);
        this.blocks.push({ type: "tool", id: event.id, name: event.name, input: "", extra: event.extra });
        break;
      case "toolInput": {
        const position = this.toolAt.get(event.index);
        const block = position === undefined ? undefined : this.blocks[position];
        if (block?.type === "tool") block.input += event.json;
        break;
      }
    }
  }

  tools(): Extract<Block, { type: "tool" }>[] {
    return this.blocks.filter((block): block is Extract<Block, { type: "tool" }> => block.type === "tool");
  }
}
