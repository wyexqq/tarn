import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 18766);
const DELAY = Number(process.env.MOCK_DELAY ?? 12);
const log = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const words = (text) => text.match(/\S+\s*|\n+/g) ?? [];

const ANSWER = `Компоновщик не находит **MSVC**, поэтому сборка падает.

1. Установи Build Tools с компонентом C++.
2. Открой новый терминал.

\`\`\`rust
fn main() {
    println!("Сборка работает");
}
\`\`\`

| Шаг | Статус |
| --- | ------ |
| Установка | готово |

Подробности в [документации](https://www.rust-lang.org/).`;

function widgetFor(text) {
  const t = text.toLowerCase();
  if (t.includes("график")) return { kind: "chart", title: "Расходы за неделю", chart: { type: "bar", labels: ["Пн", "Вт", "Ср", "Чт", "Пт"], series: [{ name: "Opus", values: [2, 3.4, 1.8, 4.2, 2.9] }, { name: "Sonnet", values: [0.8, 1.1, 0.6, 1.4, 0.9] }], unit: "$" } };
  if (t.includes("тест")) return { kind: "quiz", title: "Столицы", questions: [{ question: "Столица Франции?", options: ["Париж", "Лион", "Марсель"], answer: 0, explain: "Париж" }, { question: "Столица Японии?", options: ["Осака", "Токио"], answer: 1 }] };
  if (t.includes("страниц")) return { kind: "page", title: "Счётчик", html: '<div style="padding:16px;font-family:var(--font)"><b style="color:var(--accent)">Счётчик</b><p id="n">0</p><button onclick="n.textContent=+n.textContent+1">+1</button> <button onclick="tarn.send(\'Счётчик: \'+n.textContent)">Отправить</button></div>' };
  if (t.includes("рисун")) return { kind: "drawing", title: "Треугольник", svg: '<svg viewBox="0 0 200 120"><path d="M20 100 L100 20 L180 100 Z" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="3"/></svg>', caption: "Равнобедренный" };
  if (t.includes("бот")) return { kind: "bot", title: "Заявки", bot: { name: "Заявки", start: "home", screens: [{ id: "home", text: "Привет! Что нужно?", buttons: [[{ text: "Оставить заявку", go: "form" }]] }, { id: "form", text: "Напиши телефон", next: "done" }, { id: "done", text: "Спасибо, перезвоним" }] } };
  if (t.includes("сайт")) return { kind: "phone", title: "Кофейня", html: '<div style="padding:20px"><h2>Кофейня</h2><button>Меню</button></div>' };
  return null;
}

function lastUserText(messages, openai) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      const text = m.content.filter((c) => c.type === "text").map((c) => c.text).join(" ");
      if (text) return text;
      if (m.content.some((c) => c.type === "tool_result")) return "__tool_result__";
    }
  }
  return openai ? "" : "";
}

function validateAnthropic(body) {
  const msgs = body.messages ?? [];
  if (msgs.length === 0 || msgs[0].role !== "user") return "first message must be user";
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!Array.isArray(m.content) || m.content.length === 0) return `messages.${i}: empty content`;
    if (m.role === "assistant") {
      const uses = m.content.filter((c) => c.type === "tool_use").map((c) => c.id);
      for (const c of m.content) {
        if (c.type === "thinking" && c.signature !== "sig-ok") return `messages.${i}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation.`;
        if (c.type === "tool_use" && !/^[a-zA-Z0-9_-]+$/.test(c.id)) return `messages.${i}: bad tool id`;
      }
      if (uses.length) {
        const next = msgs[i + 1];
        const results = (next?.content ?? []).filter((c) => c.type === "tool_result").map((c) => c.tool_use_id);
        if (!next || uses.some((id) => !results.includes(id))) return `messages.${i}: tool_use without tool_result`;
      }
    }
  }
  if (body.thinking && body.thinking.type !== "adaptive") return "thinking must be adaptive";
  if (body.temperature !== undefined) return "temperature not allowed";
  return null;
}

async function anthropic(req, res, body) {
  if (req.headers["x-api-key"] !== "sk-ant-test") {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
  }
  const problem = validateAnthropic(body);
  if (problem) {
    log.push({ problem });
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: problem } }));
  }
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const input = Math.round(JSON.stringify(body).length / 4);
  send("message_start", { type: "message_start", message: { usage: { input_tokens: input, cache_read_input_tokens: 0 } } });
  const isSummary = (body.system ?? "").startsWith("Сожми разговор");
  const text = lastUserText(body.messages);
  let index = 0;
  const textBlock = async (content) => {
    send("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
    for (const w of words(content)) {
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: w } });
      await sleep(DELAY);
    }
    send("content_block_stop", { type: "content_block_stop", index });
    index++;
  };
  if (isSummary) {
    await textBlock("Пользователь чинил сборку Rust на Windows: поставил Build Tools, затем включил vendored OpenSSL.");
    send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30 } });
    return res.end();
  }
  if (body.thinking) {
    send("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } });
    send("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: "Думаю, как лучше ответить." } });
    send("content_block_delta", { type: "content_block_delta", index, delta: { type: "signature_delta", signature: "sig-ok" } });
    send("content_block_stop", { type: "content_block_stop", index });
    index++;
  }
  if (text === "__tool_result__") {
    await textBlock("Готово, виджет выше.");
    send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } });
    return res.end();
  }
  if (text.toLowerCase().includes("запомни")) {
    await textBlock("Запоминаю.");
    send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${Date.now()}`, name: "remember", input: {} } });
    send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify({ text: "Пользователь любит короткие ответы" }) } });
    send("content_block_stop", { type: "content_block_stop", index });
    send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } });
    return res.end();
  }
  if (text.toLowerCase().includes("отказ")) {
    send("message_delta", { type: "message_delta", delta: { stop_reason: "refusal" }, usage: { output_tokens: 1 } });
    return res.end();
  }
  if (text.toLowerCase().includes("ошибк")) {
    send("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    return res.end();
  }
  const widget = widgetFor(text);
  if (widget) {
    await textBlock("Вот что получилось:");
    send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${Date.now()}`, name: "show_widget", input: {} } });
    const json = JSON.stringify(widget);
    for (let i = 0; i < json.length; i += 40) {
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(i, i + 40) } });
      await sleep(DELAY / 2);
    }
    send("content_block_stop", { type: "content_block_stop", index });
    send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: Math.round(json.length / 4) } });
    return res.end();
  }
  await textBlock(text.toLowerCase().includes("длин") ? ANSWER.repeat(6) : ANSWER);
  send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 180 } });
  res.end();
}

async function openai(req, res, body, provider) {
  if (req.headers.authorization !== "Bearer sk-proj-test") {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
  }
  const msgs = body.messages ?? [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "assistant" && m.tool_calls) {
      for (const call of m.tool_calls) {
        if (!msgs.slice(i + 1).some((x) => x.role === "tool" && x.tool_call_id === call.id)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: { message: "tool_call without tool message" } }));
        }
      }
    }
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  const last = msgs[msgs.length - 1];
  const text = last?.role === "tool" ? "__tool_result__" : typeof last?.content === "string" ? last.content : (last?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
  const widget = text === "__tool_result__" ? null : widgetFor(text);
  if (widget) {
    chunk({ role: "assistant", content: "Держи график от GPT:" });
    const json = JSON.stringify(widget);
    chunk({ tool_calls: [{ index: 0, id: "call_abc|1", type: "function", function: { name: "show_widget", arguments: "" } }] });
    for (let i = 0; i < json.length; i += 50) {
      chunk({ tool_calls: [{ index: 0, function: { arguments: json.slice(i, i + 50) } }] });
      await sleep(DELAY / 2);
    }
    chunk({}, "tool_calls");
  } else {
    const reply = text === "__tool_result__" ? "График выше." : `Ответ от ${provider}: всё работает.`;
    chunk({ role: "assistant", reasoning_content: "Коротко подумал." });
    for (const w of words(reply)) {
      chunk({ content: w });
      await sleep(DELAY);
    }
    chunk({}, "stop");
  }
  if (body.stream_options?.include_usage) {
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: Math.round(JSON.stringify(body).length / 4), completion_tokens: 25 } })}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

function models(provider, req, res) {
  const ok = provider === "anthropic" ? req.headers["x-api-key"] === "sk-ant-test" : req.headers.authorization === "Bearer sk-proj-test";
  if (!ok) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "invalid key" } }));
  }
  const data =
    provider === "anthropic"
      ? [
          { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", max_input_tokens: 1000000, max_tokens: 128000 },
          { id: "claude-opus-5-5", display_name: "Claude Opus 5.5", max_input_tokens: 1000000, max_tokens: 128000 },
          { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", max_input_tokens: 1000000, max_tokens: 64000 },
          { id: "claude-haiku-4-5-20251001", display_name: "Claude Haiku 4.5", max_input_tokens: 200000, max_tokens: 64000 },
        ]
      : [{ id: "gpt-5" }, { id: "gpt-5-mini" }, { id: "gpt-5-2025-08-07" }, { id: "text-embedding-3-large" }, { id: "whisper-1" }];
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ data }));
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const [, provider, ...rest] = url.pathname.split("/");
  const path = rest.join("/");
  if (url.pathname === "/__log") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(log));
  }
  let raw = "";
  for await (const part of req) raw += part;
  const body = raw ? JSON.parse(raw) : {};
  log.push({ provider, path, model: body.model, tools: (body.tools ?? []).length, thinking: body.thinking, messages: (body.messages ?? []).length });
  if (path.startsWith("models")) return models(provider, req, res);
  if (provider === "anthropic" && path === "messages") return anthropic(req, res, body);
  if (path === "chat/completions") return openai(req, res, body, provider);
  res.writeHead(404);
  res.end();
}).listen(PORT, "127.0.0.1", () => console.log(`mock on ${PORT}`));
