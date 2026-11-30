import { Match, Switch, createMemo } from "solid-js";

import { parseWidget, type WidgetSpec } from "../../widgets/types";
import { MockBotWidget } from "./BotWidgets";
import { ChartWidget } from "./ChartWidget";
import { DrawingWidget } from "./DrawingWidget";
import { QuizWidget } from "./QuizWidget";
import { PageWidget, PhoneSiteWidget } from "./SandboxFrame";

function WidgetBody(props: { spec: WidgetSpec }) {
  const title = () => props.spec.title || "Виджет";
  return (
    <Switch>
      <Match when={props.spec.kind === "chart" && props.spec.chart}>{(chart) => <ChartWidget title={title()} spec={chart()} />}</Match>
      <Match when={props.spec.kind === "quiz" && props.spec.questions}>{(questions) => <QuizWidget title={title()} questions={questions()} />}</Match>
      <Match when={props.spec.kind === "drawing" && props.spec.svg}>
        {(svg) => <DrawingWidget title={title()} svg={svg()} paper={Boolean(props.spec.paper)} caption={props.spec.caption} />}
      </Match>
      <Match when={props.spec.kind === "page" && props.spec.html}>{(html) => <PageWidget title={title()} html={html()} />}</Match>
      <Match when={props.spec.kind === "phone" && props.spec.html}>{(html) => <PhoneSiteWidget title={title()} html={html()} />}</Match>
      <Match when={props.spec.kind === "bot" && props.spec.bot}>{(bot) => <MockBotWidget title={title()} spec={bot()} />}</Match>
    </Switch>
  );
}

export function InlineWidget(props: { input: string }) {
  const spec = createMemo(() => parseWidget(props.input));
  return (
    <Switch>
      <Match when={spec()}>{(shown) => <WidgetBody spec={shown()} />}</Match>
    </Switch>
  );
}
