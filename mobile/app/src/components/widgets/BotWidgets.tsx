import { For, createEffect, createSignal, on, onCleanup } from "solid-js";

import { bubbleFromMock, type Bubble, type BubbleButton } from "../../widgets/botView";
import { answerToPress, answerToText, startConversation, withUserText, type MockState } from "../../widgets/mockBot";
import type { BotSpec } from "../../widgets/types";
import { BotKindIcon, RestartIcon } from "../icons";
import { BotChat } from "./BotChat";
import { Phone } from "./Phone";
import { WidgetAction, WidgetCard } from "./WidgetCard";

const REPLY_DELAY_MS = 420;
const SHOWN_LOG_ENTRIES = 14;

function MockBot(props: { spec: BotSpec; restartTick: number }) {
  const [state, setState] = createSignal<MockState>(startConversation(props.spec, Date.now()));
  const [typing, setTyping] = createSignal(false);
  const timers = new Set<number>();

  const answerLater = (answer: (current: MockState) => MockState) => {
    setTyping(true);
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      setTyping(timers.size > 0);
      setState((current) => answer(current));
    }, REPLY_DELAY_MS);
    timers.add(timer);
  };

  const clearTimers = () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    timers.clear();
    setTyping(false);
  };

  createEffect(
    on(
      () => props.restartTick,
      () => {
        clearTimers();
        setState(startConversation(props.spec, Date.now()));
      },
      { defer: true },
    ),
  );

  onCleanup(clearTimers);

  const send = (text: string) => {
    setState(withUserText(state(), text, Date.now()));
    answerLater((current) => answerToText(props.spec, current, text, Date.now()));
  };

  const press = (bubble: Bubble, button: BubbleButton) => {
    if (button.action.kind !== "go") {
      return;
    }
    const pressed = button.action.button;
    if (pressed.edit) {
      setState(answerToPress(props.spec, state(), bubble.id, pressed, Date.now()));
      return;
    }
    answerLater((current) => answerToPress(props.spec, current, bubble.id, pressed, Date.now()));
  };

  const keyboard = () => state().keyboard?.map((row) => row.map((button) => button.text)) ?? null;

  return (
    <div class="phone-stage">
      <Phone label={props.spec.name}>
        <BotChat name={props.spec.name} typing={typing()} bubbles={state().messages.map(bubbleFromMock)} keyboard={keyboard()} onSend={send} onPress={press} />
      </Phone>
      <div class="phone-side">
        <strong>Что делал бот</strong>
        <ul class="phone-log">
          <For each={state().log.slice(0, SHOWN_LOG_ENTRIES)} fallback={<li>пока ничего</li>}>
            {(entry) => (
              <li>
                <b>{entry.method}</b> {entry.detail}
              </li>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}


export function MockBotWidget(props: { title: string; spec: BotSpec }) {
  const [restartTick, setRestartTick] = createSignal(0);
  return (
    <WidgetCard
      icon={<BotKindIcon />}
      title={props.title}
      actions={
        <WidgetAction label="Начать заново" onClick={() => setRestartTick(restartTick() + 1)}>
          <RestartIcon />
        </WidgetAction>
      }
    >
      <MockBot spec={props.spec} restartTick={restartTick()} />
    </WidgetCard>
  );
}
