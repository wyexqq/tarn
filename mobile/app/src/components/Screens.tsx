import { For, Show, createMemo, createSignal, onMount } from "solid-js";

import { contextOf } from "../engine";
import { dayGroup, formatK, formatMoney, formatNumber, pluralRu, shortWhen } from "../format";
import { haptic } from "../native";
import { PROVIDERS, guessProvider, providerOf, shortName } from "../providers";
import { allModels, chatById, modelInfo, openChat, saveKey, saveSettings, showToast, state, wipeEverything } from "../store";
import { effectiveTheme, themeChoice, type ThemeChoice } from "../theme";
import { back, closeDrawer, drawerOpen, freshChatId, go, goRoot, openSheet, setKeyProvider, setMemoryEditId, setMenuChatId, setModelPurpose } from "../ui";
import { Composer } from "./Composer";
import { BigLogo, Icon, Mark } from "./icons";
import { APP_VERSION, RELAY_URL } from "../config";

function Top(props: { title: string; right?: any }) {
  return (
    <div class="top">
      <button class="ib" aria-label="Назад" onClick={() => back()}>
        <Icon name="back" />
      </button>
      <div class="grow ttl">{props.title}</div>
      {props.right}
    </div>
  );
}

export function Onboarding() {
  const [provider, setProvider] = createSignal("anthropic");
  const [key, setKey] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [shake, setShake] = createSignal(0);

  const submit = async () => {
    const value = key().trim();
    if (!value) {
      setError("Вставь ключ");
      setShake(shake() + 1);
      haptic("warning");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await saveKey(provider(), value);
      haptic("success");
      showToast("Ключ работает");
      goRoot("home");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setShake(shake() + 1);
      haptic("warning");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="login">
      <div class="lg">
        <BigLogo />
        <b>Tarn</b>
      </div>
      <div class="rise">
        <div class="presets" style={{ "justify-content": "center", padding: "0 20px 6px" }}>
          <For each={PROVIDERS}>
            {(item) => (
              <button classList={{ on: provider() === item.id }} onClick={() => setProvider(item.id)}>
                {item.name}
              </button>
            )}
          </For>
        </div>
        <Show when={shake()} keyed fallback={<KeyField />}>
          <div class="shake">
            <KeyField />
          </div>
        </Show>
        <button class="btn" disabled={busy()} onClick={() => void submit()}>
          <Show when={!busy()} fallback={<span class="spin" />}>
            Начать
          </Show>
        </button>
        <div class="err">{error()}</div>
      </div>
    </div>
  );

  function KeyField() {
    return (
      <div class="field">
        <input
          type="password"
          autocomplete="off"
          spellcheck={false}
          placeholder={`Вставь API-ключ ${providerOf(provider()).name}`}
          value={key()}
          onInput={(event) => {
            setKey(event.currentTarget.value);
            const guessed = guessProvider(event.currentTarget.value);
            if (guessed) {
              setProvider(guessed);
            }
          }}
          onKeyDown={(event) => event.key === "Enter" && void submit()}
        />
      </div>
    );
  }
}

export function Home() {
  const recent = () => state.chats.slice(0, 3);
  const connected = () => PROVIDERS.filter((provider) => state.keys[provider.id]);
  return (
    <>
      <div class="top">
        <button class="ib" aria-label="История" onClick={() => drawerToggle()}>
          <Icon name="menu" />
        </button>
        <div class="grow brand">
          <Mark />
          Tarn
        </div>
        <button class="ib" aria-label="Настройки" onClick={() => go("settings")}>
          <Icon name="gear" />
        </button>
      </div>
      <div class="scroll">
        <div class="rise">
          <div class="hero">
            <h2>С чего начнём?</h2>
          </div>
          <Show when={recent().length > 0}>
            <div class="label">Продолжить</div>
          </Show>
          <For each={recent()}>
            {(chat) => (
              <button class="row" onClick={() => void openChatView(chat.id)}>
                <span class="t">{chat.title}</span>
                <span class="m">{shortWhen(chat.updatedAt)}</span>
              </button>
            )}
          </For>
          <div class="prov">
            <For each={connected()}>
              {(provider) => (
                <span>
                  <i class="dot" />
                  {provider.name}
                </span>
              )}
            </For>
            <span class="add" onClick={() => go("keys")}>
              + добавить ключ
            </span>
          </div>
        </div>
      </div>
      <Composer placeholder="Спроси что угодно" />
    </>
  );
}

function drawerToggle(): void {
  import("../ui").then((ui) => ui.openDrawer());
}

export async function openChatView(id: string): Promise<void> {
  await openChat(id);
  closeDrawer();
  if (state.currentId === id) {
    import("../ui").then((ui) => ui.go("chat"));
  }
}

export function Drawer() {
  const [query, setQuery] = createSignal("");
  const groups = createMemo(() => {
    const text = query().trim().toLowerCase();
    const map = new Map<string, typeof state.chats>();
    for (const chat of state.chats) {
      if (text && !chat.title.toLowerCase().includes(text)) continue;
      const group = dayGroup(chat.updatedAt);
      map.set(group, [...(map.get(group) ?? []), chat]);
    }
    return [...map.entries()];
  });
  let serial = 0;
  return (
    <aside class="drawer" classList={{ on: drawerOpen() }}>
      <button
        class="newbtn"
        onClick={() => {
          void openChat(null);
          goRoot("home");
        }}
      >
        <Icon name="new" />
        Новый чат
      </button>
      <div class="search">
        <Icon name="search" />
        <input placeholder="Найти чат" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
      </div>
      <div class="scroll">
        <Show when={drawerOpen()} keyed>
          {(() => {
            serial = 0;
            return null;
          })()}
          <Show when={groups().length > 0} fallback={<div class="empty">{state.chats.length === 0 ? "Здесь появятся чаты" : "Ничего не нашлось"}</div>}>
            <For each={groups()}>
              {([group, chats]) => (
                <>
                  <div class="label" style={{ "animation-delay": `${serial++ * 22}ms` }}>
                    {group}
                  </div>
                  <For each={chats}>
                    {(chat) => (
                      <div
                        data-chat-id={chat.id}
                        class="hist-row"
                        classList={{ cur: state.currentId === chat.id, fresh: freshChatId() === chat.id }}
                        style={{ "animation-delay": `${Math.min(serial++, 14) * 22}ms` }}
                        onClick={() => void openChatView(chat.id)}
                      >
                        <Show when={state.streamingId && state.currentId === chat.id}>
                          <span class="spinning" />
                        </Show>
                        <span class="t">{chat.title}</span>
                        <button
                          class="ib"
                          aria-label="Действия"
                          onClick={(event) => {
                            event.stopPropagation();
                            setMenuChatId(chat.id);
                            openSheet("chatmenu");
                          }}
                        >
                          <Icon name="dotsH" />
                        </button>
                      </div>
                    )}
                  </For>
                </>
              )}
            </For>
          </Show>
        </Show>
      </div>
      <div class="dfoot">
        <button class="row" onClick={() => go("spend")}>
          <Icon name="chart" />
          <span class="t">Расходы</span>
        </button>
        <button class="row" onClick={() => go("settings")}>
          <Icon name="gear" />
          <span class="t">Настройки</span>
        </button>
      </div>
    </aside>
  );
}

type Period = "week" | "month" | "year";

export function Spend() {
  const [period, setPeriod] = createSignal<Period>("month");
  const [shownTotal, setShownTotal] = createSignal(0);
  const now = new Date();

  const buckets = createMemo(() => {
    const p = period();
    const labels: string[] = [];
    const keys: string[] = [];
    if (p === "week") {
      for (let index = 6; index >= 0; index--) {
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - index);
        keys.push(date.toDateString());
        labels.push(date.toLocaleDateString("ru-RU", { weekday: "short" }).replace(".", ""));
      }
    } else if (p === "month") {
      const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      for (let day = 1; day <= days; day++) {
        keys.push(new Date(now.getFullYear(), now.getMonth(), day).toDateString());
        labels.push(day === 1 || day % 5 === 0 ? String(day) : "");
      }
    } else {
      for (let month = 0; month <= now.getMonth(); month++) {
        keys.push(`${now.getFullYear()}-${month}`);
        labels.push(new Date(now.getFullYear(), month, 1).toLocaleDateString("ru-RU", { month: "narrow" }));
      }
    }
    const keyOf = (at: number) => {
      const date = new Date(at);
      return p === "year" ? `${date.getFullYear()}-${date.getMonth()}` : date.toDateString();
    };
    const inside = state.usage.filter((record) => keys.includes(keyOf(record.at)));
    const totals = new Map<string, number>();
    inside.forEach((record) => totals.set(record.model, (totals.get(record.model) ?? 0) + record.cost));
    const top = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    const series = top.slice(0, 4).map(([model]) => model);
    const hasOther = top.length > 4;
    const values = keys.map((key) => {
      const row = series.map(() => 0);
      let other = 0;
      for (const record of inside) {
        if (keyOf(record.at) !== key) continue;
        const position = series.indexOf(record.model);
        if (position >= 0) row[position] += record.cost;
        else other += record.cost;
      }
      return hasOther ? [...row, other] : row;
    });
    const names = [...series.map((ref) => shortName(modelInfo(ref), ref)), ...(hasOther ? ["Другие"] : [])];
    const total = inside.reduce((sum, record) => sum + record.cost, 0);
    const answers = inside.length;
    return { labels, values, names, total, answers, top: top.map(([ref, cost]) => ({ name: shortName(modelInfo(ref), ref), cost })) };
  });

  const caption = () => {
    const p = period();
    const answers = buckets().answers;
    const word = pluralRu(answers, "запрос", "запроса", "запросов");
    if (p === "week") return `За 7 дней · ${formatNumber(answers)} ${word}`;
    if (p === "month") return `За ${now.toLocaleDateString("ru-RU", { month: "long" })} · ${formatNumber(answers)} ${word}`;
    return `За ${now.getFullYear()} · ${formatNumber(answers)} ${word}`;
  };

  const animateTotal = () => {
    const target = buckets().total;
    const started = performance.now();
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = (moment: number) => {
      const progress = reduce ? 1 : Math.min(1, (moment - started) / 700);
      setShownTotal(target * (1 - Math.pow(1 - progress, 3)));
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  onMount(animateTotal);

  const chart = createMemo(() => {
    const { values, labels } = buckets();
    const W = 360, H = 190, L = 38, B = 22, T = 8;
    const max = Math.max(0.0001, ...values.map((row) => row.reduce((a, b) => a + b, 0)));
    const nice = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    const step = nice.find((candidate) => max / candidate <= 4) ?? 2000;
    const top = Math.ceil(max / step) * step;
    const y = (value: number) => T + (H - T - B) * (1 - value / top);
    const width = (W - L - 4) / Math.max(1, values.length);
    const gap = Math.max(2, width * 0.28);
    const colors = ["--s1", "--s2", "--s3", "--s4", "--s5"];
    const grid: { y: number; label: string }[] = [];
    for (let value = 0; value <= top + step / 2; value += step) {
      grid.push({ y: y(value), label: `$${value < 1 ? value.toFixed(2).replace(".", ",") : Math.round(value)}` });
    }
    const bars: { x: number; y: number; w: number; h: number; color: string; delay: number }[] = [];
    const ticks: { x: number; label: string }[] = [];
    values.forEach((row, index) => {
      let acc = 0;
      const x = L + 2 + index * width + gap / 2;
      const w = width - gap;
      row.forEach((value, k) => {
        if (value <= 0) return;
        bars.push({ x, y: y(acc + value), w, h: Math.max(1.5, y(acc) - y(acc + value) - 0.8), color: colors[k % colors.length], delay: index * 18 });
        acc += value;
      });
      if (labels[index]) ticks.push({ x: x + w / 2, label: labels[index] });
    });
    return { W, H, L, grid, bars, ticks };
  });

  return (
    <>
      <Top title="Расходы" />
      <div class="scroll">
        <div class="rise">
          <div style={{ padding: "2px 20px 6px" }}>
            <div class="seg">
              {(["week", "month", "year"] as Period[]).map((p) => (
                <button
                  classList={{ on: period() === p }}
                  onClick={() => {
                    setPeriod(p);
                    animateTotal();
                  }}
                >
                  {p === "week" ? "Неделя" : p === "month" ? "Месяц" : "Год"}
                </button>
              ))}
            </div>
          </div>
          <div class="big">
            <div class="v">{formatMoney(shownTotal())}</div>
            <div class="c">{caption()}</div>
          </div>
          <Show when={period()} keyed>
            <div class="chart">
              <svg viewBox={`0 0 ${chart().W} ${chart().H}`} width="100%" role="img" aria-label="Расходы по дням">
                <For each={chart().grid}>
                  {(line) => (
                    <>
                      <line x1={chart().L} x2={chart().W} y1={line.y} y2={line.y} stroke="var(--line)" stroke-width="1" />
                      <text x={chart().L - 6} y={line.y + 4} text-anchor="end" font-size="10.5" fill="var(--faint)">
                        {line.label}
                      </text>
                    </>
                  )}
                </For>
                <For each={chart().bars}>
                  {(bar) => <rect class="bar-r" style={{ "animation-delay": `${bar.delay}ms` }} x={bar.x} y={bar.y} width={bar.w} height={bar.h} rx={Math.min(3, bar.w / 3)} fill={`var(${bar.color})`} />}
                </For>
                <For each={chart().ticks}>
                  {(tick) => (
                    <text x={tick.x} y={chart().H - 6} text-anchor="middle" font-size="10.5" fill="var(--faint)">
                      {tick.label}
                    </text>
                  )}
                </For>
              </svg>
            </div>
          </Show>
          <div class="legend">
            <For each={buckets().names}>
              {(name, index) => (
                <span>
                  <i class="sw" style={{ background: `var(${["--s1", "--s2", "--s3", "--s4", "--s5"][index() % 5]})` }} />
                  {name}
                </span>
              )}
            </For>
          </div>
          <Show when={buckets().top.length > 0} fallback={<div class="empty">Тут появятся расходы, когда ты начнёшь общаться</div>}>
            <div class="sec">По моделям</div>
            <div class="card">
              <For each={buckets().top}>
                {(row, index) => (
                  <div class="row block">
                    <div style={{ display: "flex", "justify-content": "space-between", gap: "10px" }}>
                      <span class="t">{row.name}</span>
                      <span class="m">{formatMoney(row.cost)}</span>
                    </div>
                    <div class="bar">
                      <i style={{ width: `${(row.cost / Math.max(0.000001, buckets().total)) * 100}%`, background: `var(${["--s1", "--s2", "--s3", "--s4", "--s5"][Math.min(index(), 4)]})` }} />
                    </div>
                  </div>
                )}
              </For>
            </div>
            <div class="sec">Самые дорогие чаты</div>
            <div class="card">
              <For each={[...state.chats].filter((chat) => chat.cost > 0).sort((a, b) => b.cost - a.cost).slice(0, 5)}>
                {(chat) => (
                  <button class="row" onClick={() => void openChatView(chat.id)}>
                    <span class="t">{chat.title}</span>
                    <span class="m">{formatMoney(chat.cost)}</span>
                  </button>
                )}
              </For>
            </div>
          </Show>
          <div class="pad" />
        </div>
      </div>
    </>
  );
}

const LANGUAGES: [string, string][] = [
  ["ru-RU", "Русский"],
  ["en-US", "English"],
  ["uk-UA", "Українська"],
  ["de-DE", "Deutsch"],
  ["es-ES", "Español"],
];

export function languageName(code: string): string {
  return LANGUAGES.find(([value]) => value === code)?.[1] ?? code;
}

export { LANGUAGES };

export function Settings() {
  const [latency, setLatency] = createSignal<number | null>(null);
  const [online, setOnline] = createSignal<boolean | null>(null);
  onMount(async () => {
    const started = performance.now();
    try {
      const response = await fetch(`${RELAY_URL}/health`, { cache: "no-store" });
      setOnline(response.ok);
      setLatency(Math.round(performance.now() - started));
    } catch {
      setOnline(false);
    }
  });
  const keysCount = () => PROVIDERS.filter((provider) => state.keys[provider.id]).length;
  const defaultName = () => (state.settings.model ? shortName(modelInfo(state.settings.model), state.settings.model) : "Не выбрана");
  return (
    <>
      <Top title="Настройки" />
      <div class="scroll">
        <div class="rise">
          <div class="sec">Модели</div>
          <div class="card">
            <button class="row" onClick={() => go("keys")}>
              <span class="t">Ключи</span>
              <span class="val">
                {keysCount()} из {PROVIDERS.length}
              </span>
              <Icon name="chev" class="chev" />
            </button>
            <button
              class="row"
              onClick={() => {
                setModelPurpose("default");
                openSheet("models");
              }}
            >
              <span class="t">Модель по умолчанию</span>
              <span class="val">{defaultName()}</span>
              <Icon name="chev" class="chev" />
            </button>
            <button class="row" onClick={() => go("spend")}>
              <span class="t">Расходы</span>
              <Icon name="chev" class="chev" />
            </button>
            <div class="row">
              <span class="t">Связь</span>
              <span class="val">
                <i class="dot" classList={{ off: online() === null, bad: online() === false }} />
                {online() === null ? "…" : online() ? `${latency()} мс` : "Нет связи"}
              </span>
            </div>
          </div>
          <div class="sec">Чаты</div>
          <div class="card">
            <button class="row" onClick={() => openSheet("limit")}>
              <span class="t">Лимит контекста</span>
              <span class="val">{formatK(state.settings.limit)}</span>
              <Icon name="chev" class="chev" />
            </button>
            <button class="row" onClick={() => go("memory")}>
              <span class="t">Память</span>
              <span class="val">
                {state.memory.length} {pluralRu(state.memory.length, "запись", "записи", "записей")}
              </span>
              <Icon name="chev" class="chev" />
            </button>
          </div>
          <div class="sec">Внешний вид</div>
          <div class="card">
            <div class="row">
              <div class="seg" style={{ flex: 1 }}>
                {(["system", "light", "dark"] as ThemeChoice[]).map((value) => (
                  <button classList={{ on: themeChoice() === value }} onClick={() => void saveSettings({ theme: value })}>
                    {value === "system" ? "Система" : value === "light" ? "Светлая" : "Тёмная"}
                  </button>
                ))}
              </div>
            </div>
            <button class="row" onClick={() => openSheet("language")}>
              <span class="t">Язык диктовки</span>
              <span class="val">{languageName(state.settings.dictation)}</span>
              <Icon name="chev" class="chev" />
            </button>
          </div>
          <WipeButton />
          <div style={{ "text-align": "center", color: "var(--faint)", "font-size": "13px", margin: "4px 0 18px" }}>Tarn {APP_VERSION} · {effectiveTheme() === "dark" ? "тёмная" : "светлая"} тема</div>
        </div>
      </div>
    </>
  );
}

function WipeButton() {
  const [armed, setArmed] = createSignal(false);
  let timer = 0;
  return (
    <button
      class="btn ghost"
      onClick={async () => {
        if (!armed()) {
          setArmed(true);
          haptic("warning");
          timer = window.setTimeout(() => setArmed(false), 3500);
          return;
        }
        window.clearTimeout(timer);
        await wipeEverything();
        goRoot("onboarding");
      }}
    >
      {armed() ? "Нажми ещё раз, чтобы стереть" : "Стереть все данные"}
    </button>
  );
}

export function Keys() {
  return (
    <>
      <Top title="Ключи" />
      <div class="scroll">
        <div class="card rise">
          <For each={PROVIDERS}>
            {(provider) => {
              const key = () => state.keys[provider.id];
              const count = () => (state.models[provider.id] ?? []).length;
              return (
                <button
                  class="row"
                  onClick={() => {
                    setKeyProvider(provider.id);
                    openSheet("keyedit");
                  }}
                >
                  <i class="dot" classList={{ off: !key() }} />
                  <span class="t">{provider.name}</span>
                  <span class="kv">{key() ? `${key().slice(0, 7)}…${key().slice(-4)}` : "Добавить"}</span>
                  <Show when={key() && count()}>
                    <span class="val">{count()}</span>
                  </Show>
                  <Icon name="chev" class="chev" />
                </button>
              );
            }}
          </For>
        </div>
      </div>
    </>
  );
}

export function Memory() {
  return (
    <>
      <Top
        title="Память"
        right={
          <button
            class="ib"
            aria-label="Добавить"
            onClick={() => {
              setMemoryEditId(null);
              openSheet("memoryedit");
            }}
          >
            <Icon name="plus" />
          </button>
        }
      />
      <div class="scroll">
        <Show when={state.memory.length > 0} fallback={<div class="empty">Модель сама запоминает важное из чатов. Можно добавить запись вручную</div>}>
          <div class="card rise">
            <For each={state.memory}>
              {(entry) => (
                <div
                  class="row"
                  onClick={() => {
                    setMemoryEditId(entry.id);
                    openSheet("memoryedit");
                  }}
                >
                  <span class="t" style={{ "white-space": "normal" }}>
                    {entry.text}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </>
  );
}

export function useContextOf(chatId: () => string | null) {
  return createMemo(() => {
    const chat = chatById(chatId());
    const messages = chat && state.currentId === chat.id ? state.messages : [];
    return contextOf(chat, messages, chat?.model ?? state.settings.model);
  });
}

export { allModels };
