import type { ToolSpec } from "./stream";

export const TOOL_WIDGET = "show_widget";
export const TOOL_REMEMBER = "remember";
export const TOOL_FORGET = "forget";

const KINDS = ["chart", "quiz", "drawing", "page", "phone", "bot"];
const CHART_TYPES = ["bar", "line", "parts"];
const MAX_SERIES = 8;
const MAX_POINTS = 400;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const MAX_QUESTIONS = 30;
const MAX_SVG_BYTES = 400 * 1024;
const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_SCREENS = 60;

const WIDGET_DESCRIPTION =
  "Показать в ответе живой виджет. Он встаёт в то место ответа, где ты его вызвал: пиши текст до и после вызова как обычно и не пересказывай содержимое виджета словами. " +
  "chart: график по данным. bar сравнивает категории, line показывает изменение во времени, parts делит одно целое на доли (вместо круговой диаграммы). " +
  "quiz: тест с вариантами ответов, пользователь отвечает и видит итог; результат он может прислать в чат. " +
  "drawing: схема, школьный рисунок, чертёж или иллюстрация в SVG. " +
  "page: небольшая интерактивная HTML-страница прямо в чате: калькулятор, тренажёр, наглядное объяснение. " +
  "phone: мобильный сайт или приложение на экране телефона, где можно нажимать. " +
  "bot: кликабельный макет телеграм-бота по описанию. " +
  "Пользователь смотрит с телефона, экран узкий: делай виджеты аккуратными и читаемыми на ширине около 360 пикселей. " +
  "В drawing, page и phone цвета задавай только CSS-переменными, тогда виджет подходит к светлой и тёмной теме: var(--bg) фон, var(--surface) карточки, var(--line) линии, var(--text) и var(--text-dim) текст, var(--accent), var(--blue), var(--green), var(--red), var(--yellow), var(--purple) и мягкие заливки var(--accent-soft), var(--blue-soft), var(--green-soft), var(--red-soft), var(--yellow-soft), var(--purple-soft). Шрифт var(--font). " +
  "Сеть внутри виджета закрыта: никаких внешних скриптов, шрифтов и картинок, всё пиши внутри.";

const button = {
  type: "object",
  properties: {
    text: { type: "string" },
    go: { type: "string", description: "id экрана, куда ведёт кнопка" },
    edit: { type: "boolean", description: "true меняет сообщение бота на месте вместо нового" },
    url: { type: "string", description: "ссылка вместо перехода" },
  },
  required: ["text"],
};

export const WIDGET_TOOL: ToolSpec = {
  name: TOOL_WIDGET,
  description: WIDGET_DESCRIPTION,
  schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: KINDS },
      title: { type: "string", description: "Короткий заголовок виджета" },
      chart: {
        type: "object",
        description: "Для kind chart",
        properties: {
          type: { type: "string", enum: CHART_TYPES },
          labels: { type: "array", items: { type: "string" }, description: "Подписи по оси X или названия долей" },
          series: {
            type: "array",
            items: { type: "object", properties: { name: { type: "string" }, values: { type: "array", items: { type: "number" } } }, required: ["name", "values"] },
            description: "До 8 рядов, в каждом столько значений, сколько подписей. Для parts один ряд",
          },
          unit: { type: "string", description: "Единица значений, например ₽ или %" },
          stacked: { type: "boolean", description: "Для bar: складывать ряды в один столбец" },
        },
        required: ["type", "labels", "series"],
      },
      questions: {
        type: "array",
        description: "Для kind quiz",
        items: {
          type: "object",
          properties: {
            question: { type: "string" },
            options: { type: "array", items: { type: "string" }, description: "От 2 до 6 вариантов" },
            answer: { type: "integer", description: "Номер верного варианта, с нуля" },
            explain: { type: "string", description: "Короткое объяснение после ответа" },
          },
          required: ["question", "options", "answer"],
        },
      },
      svg: { type: "string", description: "Для kind drawing: SVG с viewBox, без скриптов" },
      paper: { type: "boolean", description: "Для drawing: тетрадная клетка под рисунком, одна клетка 20 единиц viewBox" },
      caption: { type: "string", description: "Подпись под рисунком" },
      html: { type: "string", description: "Для kind page и phone: HTML с CSS и JS. Высота page подстраивается сама, экран phone 390 на 760. tarn.send(текст) кладёт текст в поле ввода пользователя" },
      bot: {
        type: "object",
        description: "Для kind bot",
        properties: {
          name: { type: "string" },
          start: { type: "string", description: "id первого экрана, его же показывает /start" },
          fallback: { type: "string", description: "Ответ на непонятный текст" },
          screens: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                text: { type: "string" },
                photo: { type: "string", description: "Подпись картинки, если сообщение с фото" },
                buttons: { type: "array", items: { type: "array", items: button }, description: "Кнопки под сообщением, ряды" },
                keyboard: { type: "array", items: { type: "array", items: button }, description: "Клавиатура вместо поля ввода, ряды" },
                next: { type: "string", description: "id экрана после любого текста пользователя" },
              },
              required: ["id", "text"],
            },
          },
        },
        required: ["name", "start", "screens"],
      },
    },
    required: ["kind", "title"],
  },
};

export const MEMORY_TOOLS: ToolSpec[] = [
  {
    name: TOOL_REMEMBER,
    description: "Запомнить факт надолго: предпочтение пользователя, решение, договорённость. Запись видна в следующих чатах. Секреты и ключи не записывать.",
    schema: { type: "object", properties: { text: { type: "string", description: "Одна короткая запись" } }, required: ["text"] },
  },
  {
    name: TOOL_FORGET,
    description: "Удалить из памяти записи, содержащие указанный фрагмент.",
    schema: { type: "object", properties: { fragment: { type: "string" } }, required: ["fragment"] },
  },
];

export const ALL_TOOLS: ToolSpec[] = [WIDGET_TOOL, ...MEMORY_TOOLS];

type Json = Record<string, unknown>;

const textOf = (value: unknown, field: string): string => {
  const raw = (value as Json | undefined)?.[field];
  return typeof raw === "string" ? raw.trim() : "";
};

function checkChart(chart: unknown): string | null {
  const record = chart as Json | undefined;
  const type = textOf(record, "type");
  if (!CHART_TYPES.includes(type)) return `Неизвестный вид графика «${type}». Можно: bar, line, parts`;
  const labels = record?.labels;
  if (!Array.isArray(labels)) return "Нет подписей labels";
  if (labels.length === 0 || labels.length > MAX_POINTS) return `Подписей должно быть от 1 до ${MAX_POINTS}`;
  const series = record?.series;
  if (!Array.isArray(series)) return "Нет рядов series";
  if (series.length === 0 || series.length > MAX_SERIES) return `Рядов должно быть от 1 до ${MAX_SERIES}. Лишнее сложи в «Другое»`;
  if (type === "parts" && series.length !== 1) return "Для parts нужен ровно один ряд";
  for (const row of series) {
    const name = textOf(row, "name");
    const values = (row as Json)?.values;
    if (!Array.isArray(values)) return `У ряда «${name}» нет values`;
    if (values.length !== labels.length) return `В ряду «${name}» ${values.length} значений, а подписей ${labels.length}`;
    if (values.some((value) => typeof value !== "number" || !Number.isFinite(value))) return `В ряду «${name}» есть значения не числами`;
    if (type === "parts" && values.some((value) => (value as number) < 0)) return "Доли не могут быть отрицательными";
  }
  return null;
}

function checkQuiz(questions: unknown): string | null {
  if (!Array.isArray(questions)) return "Нет вопросов questions";
  if (questions.length === 0 || questions.length > MAX_QUESTIONS) return `Вопросов должно быть от 1 до ${MAX_QUESTIONS}`;
  for (let index = 0; index < questions.length; index++) {
    const question = questions[index] as Json;
    const number = index + 1;
    if (!textOf(question, "question")) return `У вопроса ${number} нет текста`;
    const options = question?.options;
    if (!Array.isArray(options)) return `У вопроса ${number} нет вариантов`;
    if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) return `У вопроса ${number} должно быть от ${MIN_OPTIONS} до ${MAX_OPTIONS} вариантов`;
    const answer = question?.answer;
    if (typeof answer !== "number" || !Number.isInteger(answer) || answer < 0) return `У вопроса ${number} не указан верный ответ`;
    if (answer >= options.length) return `У вопроса ${number} номер ответа ${answer} больше числа вариантов`;
  }
  return null;
}

function checkSvg(svg: string): string | null {
  const lowered = svg.trimStart().toLowerCase();
  if (!(lowered.startsWith("<svg") || lowered.startsWith("<?xml"))) return "svg должен начинаться с тега <svg>";
  if (!lowered.includes("viewbox")) return "Добавь viewBox, чтобы рисунок масштабировался";
  if (new Blob([svg]).size > MAX_SVG_BYTES) return "Рисунок больше 400 КБ";
  return null;
}

function checkHtml(html: string): string | null {
  if (!html.trim()) return "Нет html";
  if (new Blob([html]).size > MAX_PAGE_BYTES) return "Страница больше 1 МБ";
  return null;
}

function targets(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => (Array.isArray(row) ? row : [])).map((item) => (item as Json)?.go).filter((go): go is string => typeof go === "string");
}

function checkBot(bot: unknown): string | null {
  const record = bot as Json | undefined;
  const screens = record?.screens;
  if (!Array.isArray(screens)) return "Нет экранов screens";
  if (screens.length === 0 || screens.length > MAX_SCREENS) return `Экранов должно быть от 1 до ${MAX_SCREENS}`;
  const ids = new Set<string>();
  for (const screen of screens) {
    const id = textOf(screen, "id");
    if (!id) return "У экрана нет id";
    if (ids.has(id)) return `Экран ${id} повторяется`;
    ids.add(id);
  }
  const start = textOf(record, "start");
  if (!ids.has(start)) return `Первого экрана ${start} нет среди screens`;
  for (const screen of screens) {
    const list = [...targets((screen as Json).buttons), ...targets((screen as Json).keyboard)];
    const next = (screen as Json).next;
    if (typeof next === "string") list.push(next);
    const missing = list.find((target) => !ids.has(target.trim()));
    if (missing !== undefined) return `На экране ${textOf(screen, "id")} кнопка ведёт на несуществующий экран ${missing}`;
  }
  return null;
}

export function checkWidget(rawInput: string): { ok: boolean; message: string } {
  let input: Json;
  try {
    input = JSON.parse(rawInput || "{}") as Json;
  } catch {
    return { ok: false, message: "Аргументы виджета не разобрались как JSON" };
  }
  const kind = textOf(input, "kind");
  const title = textOf(input, "title");
  if (!title) return { ok: false, message: "Нужен заголовок title" };
  let problem: string | null;
  switch (kind) {
    case "chart":
      problem = checkChart(input.chart);
      break;
    case "quiz":
      problem = checkQuiz(input.questions);
      break;
    case "drawing":
      problem = checkSvg(typeof input.svg === "string" ? input.svg : "");
      break;
    case "page":
    case "phone":
      problem = checkHtml(typeof input.html === "string" ? input.html : "");
      break;
    case "bot":
      problem = checkBot(input.bot);
      break;
    default:
      problem = `Неизвестный вид виджета «${kind}». Можно: ${KINDS.join(", ")}`;
  }
  if (problem) return { ok: false, message: problem };
  const after = kind === "quiz" ? " Ответы пользователь может прислать в чат отдельным сообщением." : kind === "bot" ? " Это макет: настоящий код бота он не запускает." : "";
  return { ok: true, message: `Виджет «${title}» показан пользователю в ответе.${after}` };
}

export function readArgument(rawInput: string, field: string): string {
  try {
    const value = (JSON.parse(rawInput || "{}") as Json)[field];
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}
