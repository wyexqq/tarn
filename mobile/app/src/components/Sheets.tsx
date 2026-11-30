import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";

import { chatMarkdown, compactChat, contextOf, deleteChat, forkChat, messageText, regenerate, renameChat, windowOf } from "../engine";
import { formatK, formatMoney } from "../format";
import { copyText, haptic, shareFile, shareText } from "../native";
import { PROVIDERS, modelRef, providerOf, shortName, splitRef, type ModelInfo } from "../providers";
import { allModels, chatById, currentChat, openChat, patchChat, refreshModels, removeKey, saveKey, saveMemory, saveSettings, showToast, state } from "../store";
import { newId } from "../db";
import {
  actionMessageId,
  closeSheet,
  drawerOpen,
  go,
  goRoot,
  keyProvider,
  memoryEditId,
  menuChatId,
  modelPurpose,
  openSheet,
  setFreshChatId,
  sheet,
  type SheetName,
} from "../ui";
import { setFilePickRequest } from "./Composer";
import { Icon } from "./icons";
import { LANGUAGES, openChatView } from "./Screens";

function Sheet(props: { name: SheetName; children: JSX.Element }) {
  return (
    <div class="sheet" classList={{ on: sheet() === props.name }} role="dialog" aria-hidden={sheet() !== props.name}>
      <div class="grab" />
      {props.children}
    </div>
  );
}

function priceLabel(model: ModelInfo): string {
  if (model.priceIn === null || model.priceOut === null) return "";
  const fmt = (value: number) => (value >= 1 || value === 0 ? `$${+value.toFixed(2)}` : `$${+value.toFixed(3)}`).replace(".", ",");
  return `${fmt(model.priceIn)} / ${fmt(model.priceOut)}`;
}

function ModelsSheet() {
  const [query, setQuery] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  createEffect(
    on(sheet, (name) => {
      if (name === "models") {
        setQuery("");
        if (allModels().length === 0 && Object.values(state.keys).some(Boolean)) {
          setLoading(true);
          void refreshModels().finally(() => setLoading(false));
        }
      }
    }),
  );
  const selected = () => (modelPurpose() === "default" ? state.settings.model : currentChat()?.model ?? state.settings.model);
  const groups = createMemo(() => {
    const text = query().trim().toLowerCase();
    return PROVIDERS.map((provider) => {
      const connected = Boolean(state.keys[provider.id]);
      const models = (state.models[provider.id] ?? []).filter((model) => !text || `${model.name} ${model.id} ${provider.name}`.toLowerCase().includes(text));
      return { provider, connected, models: text ? models : models.slice(0, provider.id === "openrouter" ? 40 : 60) };
    }).filter((group) => group.connected ? group.models.length > 0 || !text : !text);
  });
  const choose = async (model: ModelInfo) => {
    const ref = modelRef(model);
    haptic("light");
    const purpose = modelPurpose();
    if (purpose === "default") {
      await saveSettings({ model: ref });
    } else if (purpose === "regenerate") {
      closeSheet();
      void regenerate(actionMessageId() ?? undefined, ref);
      return;
    } else if (state.currentId) {
      patchChat(state.currentId, { model: ref });
    } else {
      await saveSettings({ model: ref });
    }
    window.setTimeout(closeSheet, 160);
  };
  return (
    <Sheet name="models">
      <h3>{modelPurpose() === "regenerate" ? "Ответить другой моделью" : modelPurpose() === "default" ? "Модель по умолчанию" : "Модель"}</h3>
      <div class="search">
        <Icon name="search" />
        <input placeholder="Найти модель" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
      </div>
      <div class="scroll">
        <Show when={!loading()} fallback={<div class="empty">Загружаю модели…</div>}>
          <For each={groups()}>
            {(group) => (
              <>
                <div class="grpl">
                  <i class="dot" classList={{ off: !group.connected }} />
                  {group.provider.name}
                </div>
                <Show
                  when={group.connected}
                  fallback={
                    <button
                      class="row"
                      onClick={() => {
                        import("../ui").then((ui) => {
                          ui.setKeyProvider(group.provider.id);
                          openSheet("keyedit");
                        });
                      }}
                    >
                      <span class="t" style={{ color: "var(--accent)" }}>
                        Добавить ключ
                      </span>
                    </button>
                  }
                >
                  <For each={group.models}>
                    {(model) => (
                      <button class="row mrow" classList={{ sel: modelRef(model) === selected() }} onClick={() => void choose(model)}>
                        <div class="nm">
                          <b>{model.name}</b>
                          <small>{[model.name !== model.id ? model.id : "", model.maxInput ? formatK(model.maxInput) : ""].filter(Boolean).join(" · ")}</small>
                        </div>
                        <Show when={priceLabel(model)}>
                          <div class="pr">
                            {priceLabel(model)}
                            <br />
                            <small>за 1М ток.</small>
                          </div>
                        </Show>
                        <Icon name="check" class="check" />
                      </button>
                    )}
                  </For>
                </Show>
              </>
            )}
          </For>
          <Show when={groups().length === 0}>
            <div class="empty">Ничего не нашлось</div>
          </Show>
        </Show>
      </div>
    </Sheet>
  );
}

function AttachSheet() {
  let serial = 0;
  const pick = (kind: "image" | "camera" | "file") => {
    closeSheet();
    setFilePickRequest({ kind, serial: ++serial + Date.now() });
  };
  return (
    <Sheet name="attach">
      <h3>Прикрепить</h3>
      <div class="tiles">
        <button class="tile" onClick={() => pick("image")}>
          <Icon name="image" />
          Фото
        </button>
        <button class="tile" onClick={() => pick("camera")}>
          <Icon name="camera" />
          Камера
        </button>
        <button class="tile" onClick={() => pick("file")}>
          <Icon name="file" />
          Файл
        </button>
      </div>
    </Sheet>
  );
}

function MessageActions() {
  const message = () => state.messages.find((item) => item.id === actionMessageId());
  return (
    <Sheet name="msgact">
      <button
        class="row"
        onClick={() => {
          const target = message();
          closeSheet();
          if (target) void copyText(messageText(target)).then(() => showToast("Скопировано"));
        }}
      >
        <Icon name="copy" />
        <span class="t">Копировать</span>
      </button>
      <button
        class="row"
        onClick={() => {
          closeSheet();
          void regenerate(actionMessageId() ?? undefined);
        }}
      >
        <Icon name="retry" />
        <span class="t">Ответить заново</span>
      </button>
      <button
        class="row"
        onClick={() => {
          import("../ui").then((ui) => {
            ui.setModelPurpose("regenerate");
            openSheet("models");
          });
        }}
      >
        <Icon name="swap" />
        <span class="t">Ответить другой моделью</span>
      </button>
      <button
        class="row"
        onClick={async () => {
          const chatId = state.currentId;
          const id = actionMessageId();
          closeSheet();
          if (!chatId || !id) return;
          const forked = await forkChat(chatId, id);
          if (forked) {
            await openChat(forked);
            showToast("Форк создан", "fork");
          }
        }}
      >
        <Icon name="fork" />
        <span class="t">Форкнуть отсюда</span>
      </button>
      <button
        class="row"
        onClick={() => {
          const target = message();
          closeSheet();
          if (target) void shareText("Ответ из Tarn", messageText(target)).then((result) => result === "copied" && showToast("Скопировано"));
        }}
      >
        <Icon name="share" />
        <span class="t">Поделиться</span>
      </button>
    </Sheet>
  );
}

function ChatMenu() {
  const chat = () => chatById(menuChatId());
  const [widths, setWidths] = createSignal([0, 0, 0]);
  const [busy, setBusy] = createSignal(false);
  const context = createMemo(() => {
    const current = chat();
    const messages = current && state.currentId === current.id ? state.messages : [];
    return contextOf(current, messages, current?.model ?? state.settings.model);
  });
  createEffect(
    on(sheet, (name) => {
      if (name !== "chatmenu") return;
      setWidths([0, 0, 0]);
      window.setTimeout(() => {
        const parts = context();
        setWidths([parts.instructions, parts.messages, parts.files].map((value) => Math.min(100, (value / parts.limit) * 100)));
      }, 140);
    }),
  );
  createEffect(
    on(context, (parts) => {
      if (sheet() === "chatmenu") setWidths([parts.instructions, parts.messages, parts.files].map((value) => Math.min(100, (value / parts.limit) * 100)));
    }, { defer: true }),
  );
  const percent = () => Math.max(1, Math.round((context().used / context().limit) * 100));

  const compact = async () => {
    const current = chat();
    if (!current || busy()) return;
    if (current.id !== state.currentId) await openChat(current.id);
    setBusy(true);
    const before = context().used;
    const ok = await compactChat(current.id);
    setBusy(false);
    if (ok) {
      haptic("success");
      showToast(`Сжато на ${formatK(Math.max(0, before - context().used))}`, "compress");
      if (state.currentId === current.id && !drawerOpen()) closeSheet();
    }
  };

  return (
    <Sheet name="chatmenu">
      <h3>{chat()?.title}</h3>
      <div class="ctxb">
        <div class="hd">
          <div>
            <div class="nm">Контекст</div>
            <div class="num">
              {formatK(context().used)} <small>из {formatK(context().limit)}</small>
            </div>
          </div>
          <div class="pct">{percent()}%</div>
        </div>
        <div class="cbar">
          <i style={{ width: `${widths()[0]}%`, background: "var(--s1)" }} />
          <i style={{ width: `${widths()[1]}%`, background: "var(--s2)" }} />
          <i style={{ width: `${widths()[2]}%`, background: "var(--s3)" }} />
        </div>
        <div class="cleg">
          <span>
            <i class="sw" style={{ background: "var(--s1)" }} />
            Инструкции <b>{formatK(context().instructions)}</b>
          </span>
          <span>
            <i class="sw" style={{ background: "var(--s2)" }} />
            Сообщения <b>{formatK(context().messages)}</b>
          </span>
          <span>
            <i class="sw" style={{ background: "var(--s3)" }} />
            Файлы <b>{formatK(context().files)}</b>
          </span>
        </div>
        <div class="ft">
          <span class="auto">Сожмётся сам на {formatK(context().compactAt)}</span>
          <button class="pill" classList={{ busy: busy() || state.compacting }} disabled={busy() || state.compacting || state.streamingId !== null} onClick={() => void compact()}>
            <Icon name="compress" />
            Сжать
          </button>
        </div>
      </div>
      <button class="row" onClick={() => openSheet("rename")}>
        <Icon name="pencil" />
        <span class="t">Переименовать</span>
      </button>
      <button
        class="row"
        onClick={async () => {
          const current = chat();
          if (!current) return;
          const forked = await forkChat(current.id);
          if (!forked) return;
          haptic("success");
          if (drawerOpen()) {
            closeSheet();
            setFreshChatId(forked);
            window.setTimeout(() => setFreshChatId(null), 1300);
          } else {
            await openChatView(forked);
          }
          showToast("Форк создан", "fork");
        }}
      >
        <Icon name="fork" />
        <span class="t">Форкнуть</span>
      </button>
      <button
        class="row"
        onClick={async () => {
          const current = chat();
          if (!current) return;
          closeSheet();
          await copyText(await chatMarkdown(current.id));
          showToast("Чат скопирован");
        }}
      >
        <Icon name="copy" />
        <span class="t">Скопировать</span>
      </button>
      <button
        class="row"
        onClick={async () => {
          const current = chat();
          if (!current) return;
          const text = await chatMarkdown(current.id);
          closeSheet();
          const result = await shareFile(`${current.title.replace(/[\\/:*?"<>|]/g, " ").slice(0, 60).trim() || "Чат"}.md`, text).catch(() => shareText(current.title, text));
          if (result === "copied") showToast("Скопировано");
        }}
      >
        <Icon name="share" />
        <span class="t">Поделиться</span>
      </button>
      <DeleteRow />
      <div class="spent">
        <span>Потрачено на чат</span>
        <b>{formatMoney(chat()?.cost ?? 0)}</b>
      </div>
    </Sheet>
  );

  function DeleteRow() {
    const [armed, setArmed] = createSignal(false);
    createEffect(on(sheet, () => setArmed(false)));
    return (
      <button
        class="row danger"
        onClick={async () => {
          const current = chat();
          if (!current) return;
          if (!armed()) {
            setArmed(true);
            haptic("warning");
            return;
          }
          const wasCurrent = state.currentId === current.id;
          closeSheet();
          const row = drawerOpen() ? document.querySelector<HTMLElement>(`.hist-row[data-chat-id="${current.id}"]`) : null;
          if (row) {
            row.classList.add("gone");
            await new Promise((resolve) => window.setTimeout(resolve, 300));
          }
          await deleteChat(current.id);
          haptic("success");
          showToast("Чат удалён", "trash");
          if (wasCurrent && !drawerOpen()) goRoot("home");
        }}
      >
        <Icon name="trash" />
        <span class="t">{armed() ? "Нажми ещё раз, чтобы удалить" : "Удалить"}</span>
      </button>
    );
  }
}

function RenameSheet() {
  const [value, setValue] = createSignal("");
  let input: HTMLInputElement | undefined;
  createEffect(
    on(sheet, (name) => {
      if (name === "rename") {
        setValue(chatById(menuChatId())?.title ?? "");
        window.setTimeout(() => input?.select(), 320);
      }
    }),
  );
  const save = async () => {
    const id = menuChatId();
    if (!id) return;
    await renameChat(id, value());
    closeSheet();
    showToast("Переименовано", "pencil");
  };
  return (
    <Sheet name="rename">
      <h3>Название</h3>
      <div class="field">
        <input ref={input} value={value()} onInput={(event) => setValue(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && void save()} />
      </div>
      <button class="btn" onClick={() => void save()}>
        Сохранить
      </button>
    </Sheet>
  );
}

function KeySheet() {
  const [value, setValue] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [armed, setArmed] = createSignal(false);
  createEffect(
    on(sheet, (name) => {
      if (name === "keyedit") {
        setValue("");
        setError("");
        setArmed(false);
      }
    }),
  );
  const provider = () => providerOf(keyProvider());
  const existing = () => state.keys[keyProvider()];
  const save = async () => {
    if (!value().trim()) {
      setError("Вставь ключ");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const models = await saveKey(keyProvider(), value());
      haptic("success");
      closeSheet();
      showToast(`Ключ работает · ${models.length} ${models.length === 1 ? "модель" : "моделей"}`);
    } catch (problem) {
      haptic("warning");
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet name="keyedit">
      <h3>{provider().name}</h3>
      <div class="field">
        <input
          type="password"
          autocomplete="off"
          spellcheck={false}
          placeholder={existing() ? `${existing().slice(0, 7)}…${existing().slice(-4)}` : provider().keyHint}
          value={value()}
          onInput={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => event.key === "Enter" && void save()}
        />
      </div>
      <button class="btn" disabled={busy()} onClick={() => void save()}>
        <Show when={!busy()} fallback={<span class="spin" />}>
          {existing() ? "Заменить" : "Сохранить"}
        </Show>
      </button>
      <Show when={error()}>
        <div class="err">{error()}</div>
      </Show>
      <Show when={existing()}>
        <button
          class="btn ghost"
          onClick={async () => {
            if (!armed()) {
              setArmed(true);
              haptic("warning");
              return;
            }
            await removeKey(keyProvider());
            closeSheet();
            showToast("Ключ удалён", "trash");
          }}
        >
          {armed() ? "Нажми ещё раз, чтобы удалить" : "Удалить ключ"}
        </button>
      </Show>
    </Sheet>
  );
}

const PRESETS = [200_000, 400_000, 500_000, 1_000_000];

function LimitSheet() {
  const [draft, setDraft] = createSignal(state.settings.limit);
  createEffect(on(sheet, (name) => name === "limit" && setDraft(state.settings.limit)));
  const capped = createMemo(() => {
    const value = draft();
    const seen = new Set<string>();
    const notes: string[] = [];
    for (const model of allModels()) {
      if (model.maxInput && model.maxInput < value) {
        const name = shortName(model, modelRef(model));
        const family = `${model.provider}:${formatK(model.maxInput)}`;
        if (seen.has(family) || notes.length >= 3) continue;
        seen.add(family);
        notes.push(`${name} — до ${formatK(model.maxInput)}`);
      }
    }
    return notes;
  });
  return (
    <Sheet name="limit">
      <h3>Лимит контекста</h3>
      <div class="limit-big">
        {formatK(draft())} <small>токенов</small>
      </div>
      <div class="range">
        <input type="range" min="100000" max="1000000" step="50000" value={draft()} aria-label="Лимит контекста" onInput={(event) => setDraft(Number(event.currentTarget.value))} />
      </div>
      <div class="ticks">
        <span>100k</span>
        <span>500k</span>
        <span>1M</span>
      </div>
      <div class="presets">
        <For each={PRESETS}>
          {(value) => (
            <button
              classList={{ on: draft() === value }}
              onClick={() => {
                setDraft(value);
                haptic("light");
              }}
            >
              {formatK(value)}
            </button>
          )}
        </For>
      </div>
      <div class="lim-note">
        Сжатие на {formatK(Math.round(draft() * 0.9))}.{capped().length > 0 ? ` ${capped().join(", ")}.` : ""}
      </div>
      <button
        class="btn"
        onClick={async () => {
          await saveSettings({ limit: Math.min(1_000_000, Math.max(100_000, draft())) });
          closeSheet();
          haptic("success");
          showToast(`Лимит ${formatK(state.settings.limit)}`);
        }}
      >
        Готово
      </button>
    </Sheet>
  );
}

function MemorySheet() {
  const [value, setValue] = createSignal("");
  const [armed, setArmed] = createSignal(false);
  createEffect(
    on(sheet, (name) => {
      if (name === "memoryedit") {
        setValue(state.memory.find((entry) => entry.id === memoryEditId())?.text ?? "");
        setArmed(false);
      }
    }),
  );
  const save = async () => {
    const text = value().trim();
    if (!text) return;
    const id = memoryEditId();
    const list = id ? state.memory.map((entry) => (entry.id === id ? { ...entry, text } : entry)) : [...state.memory, { id: newId(), text, at: Date.now() }];
    await saveMemory(list);
    closeSheet();
    showToast(id ? "Запись изменена" : "Запись добавлена");
  };
  return (
    <Sheet name="memoryedit">
      <h3>{memoryEditId() ? "Запись" : "Новая запись"}</h3>
      <div class="field">
        <textarea rows={3} value={value()} placeholder="Например: отвечай коротко" onInput={(event) => setValue(event.currentTarget.value)} />
      </div>
      <button class="btn" onClick={() => void save()}>
        Сохранить
      </button>
      <Show when={memoryEditId()}>
        <button
          class="btn ghost"
          onClick={async () => {
            if (!armed()) {
              setArmed(true);
              return;
            }
            await saveMemory(state.memory.filter((entry) => entry.id !== memoryEditId()));
            closeSheet();
            showToast("Запись удалена", "trash");
          }}
        >
          {armed() ? "Нажми ещё раз, чтобы удалить" : "Удалить запись"}
        </button>
      </Show>
    </Sheet>
  );
}

function LanguageSheet() {
  return (
    <Sheet name="language">
      <h3>Язык диктовки</h3>
      <For each={LANGUAGES}>
        {([code, name]) => (
          <button
            class="row mrow"
            classList={{ sel: state.settings.dictation === code }}
            onClick={async () => {
              await saveSettings({ dictation: code });
              window.setTimeout(closeSheet, 150);
            }}
          >
            <span class="t">{name}</span>
            <Icon name="check" class="check" />
          </button>
        )}
      </For>
    </Sheet>
  );
}

export function Sheets() {
  return (
    <>
      <div class="scrim2" classList={{ on: sheet() !== null }} onClick={closeSheet} />
      <ModelsSheet />
      <AttachSheet />
      <MessageActions />
      <ChatMenu />
      <RenameSheet />
      <KeySheet />
      <LimitSheet />
      <MemorySheet />
      <LanguageSheet />
    </>
  );
}

export { go, splitRef, windowOf };
