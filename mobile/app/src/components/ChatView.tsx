import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";

import { messageText, regenerate } from "../engine";
import { formatK } from "../format";
import { renderMarkdown } from "../markdown";
import { copyText, haptic, openExternal } from "../native";
import { currentChat, openChat, showToast, state, type Message, type Step } from "../store";
import type { Block } from "../stream";
import { TOOL_FORGET, TOOL_REMEMBER, TOOL_WIDGET, readArgument } from "../tools";
import { goRoot, openDrawer, openSheet, setActionMessageId, setMenuChatId, setModelPurpose } from "../ui";
import { Composer } from "./Composer";
import { Icon } from "./icons";
import { InlineWidget } from "./widgets/WidgetView";

export function handleRichClick(event: MouseEvent): void {
  const target = event.target as HTMLElement;
  const copyButton = target.closest<HTMLElement>("[data-copy-code]");
  if (copyButton) {
    event.preventDefault();
    const code = copyButton.closest(".code-block")?.querySelector("code")?.textContent ?? "";
    void copyText(code).then(() => {
      copyButton.textContent = "Скопировано";
      copyButton.classList.add("done");
      haptic("light");
      window.setTimeout(() => {
        copyButton.textContent = "Скопировать";
        copyButton.classList.remove("done");
      }, 1400);
    });
    return;
  }
  const link = target.closest<HTMLAnchorElement>("a[href]");
  if (link) {
    event.preventDefault();
    void openExternal(link.getAttribute("href") ?? "");
  }
}

function TextBlock(props: { text: string; live: boolean }) {
  const html = createMemo(() => renderMarkdown(props.text));
  return <div class="markdown" innerHTML={html() + (props.live ? '<span class="cursor"></span>' : "")} />;
}

function ThinkingBlock(props: { text: string }) {
  return (
    <Show when={props.text.trim()}>
      <details class="think">
        <summary>
          <Icon name="chev" />
          Размышления
        </summary>
        <div class="body">{props.text}</div>
      </details>
    </Show>
  );
}

function ToolBlock(props: { block: Extract<Block, { type: "tool" }>; step: Step; pending: boolean }) {
  const result = () => props.step.results?.find((item) => item.id === props.block.id);
  const complete = () => Boolean(result()) || !props.pending;
  return (
    <Switch>
      <Match when={props.block.name === TOOL_WIDGET}>
        <Show
          when={complete() && !result()?.isError}
          fallback={
            <Show when={!complete()}>
              <div class="widget-wait">
                <span class="spin-s" />
                Готовлю виджет{readArgument(props.block.input, "title") ? ` «${readArgument(props.block.input, "title")}»` : ""}
              </div>
            </Show>
          }
        >
          <div class="widget-slot">
            <InlineWidget input={props.block.input} />
          </div>
        </Show>
      </Match>
      <Match when={props.block.name === TOOL_REMEMBER && result()}>
        <div class="muted" style={{ margin: "2px 0 10px" }}>
          Запомнил: {readArgument(props.block.input, "text")}
        </div>
      </Match>
      <Match when={props.block.name === TOOL_FORGET && result()}>
        <div class="muted" style={{ margin: "2px 0 10px" }}>
          Забыл: {readArgument(props.block.input, "fragment")}
        </div>
      </Match>
    </Switch>
  );
}

function AssistantBody(props: { message: Message }) {
  const pending = () => Boolean(props.message.pending);
  const steps = () => props.message.steps ?? [];
  const lastTextKey = createMemo(() => {
    const list = steps();
    for (let s = list.length - 1; s >= 0; s--) {
      for (let b = list[s].blocks.length - 1; b >= 0; b--) {
        if (list[s].blocks[b].type === "text") return `${s}:${b}`;
      }
    }
    return "";
  });
  const visible = () => steps().some((step) => step.blocks.some((block) => (block.type === "text" && block.text) || block.type === "tool" || (block.type === "thinking" && block.text)));
  return (
    <>
      <For each={steps()}>
        {(step, stepIndex) => (
          <For each={step.blocks}>
            {(block, blockIndex) => (
              <Switch>
                <Match when={block.type === "thinking" && block}>{(thinking) => <ThinkingBlock text={(thinking() as { text: string }).text} />}</Match>
                <Match when={block.type === "text" && block}>
                  {(text) => <TextBlock text={(text() as { text: string }).text} live={pending() && lastTextKey() === `${stepIndex()}:${blockIndex()}`} />}
                </Match>
                <Match when={block.type === "tool" && block}>{(tool) => <ToolBlock block={tool() as Extract<Block, { type: "tool" }>} step={step} pending={pending()} />}</Match>
              </Switch>
            )}
          </For>
        )}
      </For>
      <Show when={pending() && !visible()}>
        <div class="dots">
          <i />
          <i />
          <i />
        </div>
      </Show>
      <Show when={props.message.refused}>
        <div class="muted">Модель отказалась отвечать на это сообщение</div>
      </Show>
      <Show when={props.message.stopped && !props.message.error}>
        <div class="muted">Остановлено</div>
      </Show>
      <Show when={props.message.error}>
        <div class="err-box">
          {props.message.error}
          <div>
            <button onClick={() => void regenerate(props.message.id)}>Повторить</button>
          </div>
        </div>
      </Show>
    </>
  );
}

function Meta(props: { message: Message }) {
  const [copied, setCopied] = createSignal(false);
  const copy = async () => {
    await copyText(messageText(props.message));
    haptic("light");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1300);
  };
  return (
    <div class="meta new">
      <button class="ib" classList={{ "ok-ic": copied() }} aria-label="Копировать" onClick={() => void copy()}>
        <Show when={copied()} keyed fallback={<Icon name="copy" />}>
          <Icon name="check" />
        </Show>
      </button>
      <button class="ib" aria-label="Ответить заново" onClick={() => void regenerate(props.message.id)}>
        <Icon name="retry" />
      </button>
      <button
        class="ib"
        aria-label="Ответить другой моделью"
        onClick={() => {
          setActionMessageId(props.message.id);
          setModelPurpose("regenerate");
          openSheet("models");
        }}
      >
        <Icon name="swap" />
      </button>
      <span class="sep" />
      <button
        class="ib"
        aria-label="Ещё"
        onClick={() => {
          setActionMessageId(props.message.id);
          openSheet("msgact");
        }}
      >
        <Icon name="dotsH" />
      </button>
    </div>
  );
}

function UserBubble(props: { message: Message; fresh: boolean }) {
  return (
    <div class="u" classList={{ new: props.fresh }}>
      <Show when={(props.message.files ?? []).length > 0}>
        <div class="files">
          <For each={props.message.files}>
            {(file) => (
              <Show
                when={file.kind === "image"}
                fallback={
                  <span class="attach-chip" style={{ animation: "none" }}>
                    <span class="thumb">
                      <Icon name="file" />
                    </span>
                    <span class="nm">{file.name}</span>
                  </span>
                }
              >
                <img src={file.preview ?? `data:${file.mime};base64,${file.data}`} alt={file.name} />
              </Show>
            )}
          </For>
        </div>
      </Show>
      {props.message.text}
    </div>
  );
}

export function ChatView() {
  let scroller: HTMLDivElement | undefined;
  const chat = () => currentChat();
  const seen = new Set<string>();
  const initial = new Set<string>(state.messages.map((message) => message.id));
  let stick = true;

  const onScroll = () => {
    if (!scroller) return;
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  };

  const toBottom = (smooth = false) => {
    if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  onMount(() => toBottom());

  createEffect(
    on(
      () => state.messages.length,
      (length, previous) => {
        if (previous !== undefined && length > previous) {
          stick = true;
          queueMicrotask(() => toBottom(true));
        }
      },
    ),
  );

  createEffect(
    on(
      () => state.currentId,
      () => {
        state.messages.forEach((message) => initial.add(message.id));
        stick = true;
        queueMicrotask(() => toBottom());
      },
      { defer: true },
    ),
  );

  const observer = new MutationObserver(() => {
    if (stick) toBottom();
  });
  onMount(() => scroller && observer.observe(scroller, { childList: true, subtree: true, characterData: true }));
  onCleanup(() => observer.disconnect());

  const isFresh = (id: string) => {
    if (initial.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  };

  let pressTimer = 0;
  let pressed: HTMLElement | null = null;
  const release = () => {
    window.clearTimeout(pressTimer);
    pressed?.classList.remove("pressing");
    pressed = null;
  };
  const press = (event: PointerEvent, message: Message) => {
    const target = event.target as HTMLElement;
    if (target.closest("button, a, iframe, details, .widget, input, textarea, pre, table")) return;
    pressed = event.currentTarget as HTMLElement;
    pressed.classList.add("pressing");
    pressTimer = window.setTimeout(() => {
      release();
      haptic("medium");
      setActionMessageId(message.id);
      openSheet("msgact");
    }, 480);
  };

  const compactionIndex = createMemo(() => {
    const id = chat()?.compaction?.upToMessageId;
    return id ? state.messages.findIndex((message) => message.id === id) : -1;
  });

  return (
    <>
      <div class="top">
        <button class="ib" aria-label="История" onClick={openDrawer}>
          <Icon name="menu" />
        </button>
        <div class="grow ttl">{chat()?.title ?? "Новый чат"}</div>
        <button class="ib" aria-label="Новый чат" onClick={startNewChat}>
          <Icon name="new" />
        </button>
        <button
          class="ib"
          aria-label="Ещё"
          onClick={() => {
            const id = chat()?.id;
            if (!id) return;
            setMenuChatId(id);
            openSheet("chatmenu");
          }}
        >
          <Icon name="dotsV" />
        </button>
      </div>
      <div class="scroll" ref={scroller} onScroll={onScroll} onClick={handleRichClick}>
        <div class="msgs">
          <For each={state.messages}>
            {(message, index) => (
              <>
                <Switch>
                  <Match when={message.role === "user"}>
                    <UserBubble message={message} fresh={isFresh(message.id)} />
                  </Match>
                  <Match when={message.role === "assistant"}>
                    <div
                      class="a"
                      classList={{ new: isFresh(message.id) }}
                      onPointerDown={(event) => press(event, message)}
                      onPointerUp={release}
                      onPointerLeave={release}
                      onPointerCancel={release}
                      onContextMenu={(event) => event.preventDefault()}
                    >
                      <AssistantBody message={message} />
                      <Show when={!message.pending && (message.steps ?? []).length > 0 && !message.error}>
                        <Meta message={message} />
                      </Show>
                    </div>
                  </Match>
                </Switch>
                <Show when={index() === compactionIndex()}>
                  <div class="note">Начало чата сжато{chat()?.compaction?.saved ? ` · −${formatK(chat()?.compaction?.saved ?? 0)}` : ""}</div>
                </Show>
              </>
            )}
          </For>
          <Show when={state.compacting}>
            <div class="note">Сжимаю историю…</div>
          </Show>
        </div>
      </div>
      <Composer placeholder="Ответить" />
    </>
  );
}

export function copyWholeMessage(message: Message): void {
  void copyText(messageText(message)).then(() => showToast("Скопировано"));
}

export function startNewChat(): void {
  void openChat(null);
  goRoot("home");
}
