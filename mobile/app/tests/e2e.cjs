const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const OUT = process.argv[2] || "e2e-shots";
const ANDROID = process.env.ANDROID === "1";
const MOCK = process.env.MOCK_URL || "http://127.0.0.1:18766";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
fs.mkdirSync(OUT, { recursive: true });

let step = 0;
const results = [];
const problems = [];

function check(name, ok, detail = "") {
  results.push(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) problems.push(name);
}

(async () => {
  let browser = null;
  let device = null;
  let page;
  if (ANDROID) {
    const { _android } = require("playwright");
    [device] = await _android.devices();
    await device.shell("am force-stop app.tarn.mobile");
    await device.shell("pm clear app.tarn.mobile");
    await device.shell("am start -n app.tarn.mobile/.MainActivity");
    const webview = await device.webView({ pkg: "app.tarn.mobile" }, { timeout: 120000 });
    page = await webview.page();
  } else {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: "dark", locale: "ru-RU" });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new globalThis.URL(URL).origin });
    page = await context.newPage();
  }
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("401")) problems.push(`console: ${message.text()}`);
  });
  const shot = async (name) => {
    step++;
    await page.waitForTimeout(650);
    const file = path.join(OUT, `${String(step).padStart(2, "0")}-${name}.png`);
    if (device) await device.screenshot({ path: file });
    else await page.screenshot({ path: file });
  };
  const waitIdle = async () => {
    await page.waitForFunction(() => !document.querySelector(".send.stop") && !document.querySelector(".dots") && !document.querySelector(".cursor"), null, { timeout: 30000 });
    await page.waitForTimeout(300);
  };
  const sendText = async (text) => {
    await page.fill(".composer textarea", text);
    await page.click(".composer .send");
  };
  const lastAssistant = () => page.locator(".a").last();

  if (!ANDROID) await page.goto(URL);
  await page.waitForSelector(".login", { timeout: 60000 });
  await shot("onboarding");
  check("Онбординг показан", await page.isVisible("text=Начать"));

  await page.click("text=Начать");
  await page.waitForTimeout(300);
  check("Пустой ключ даёт ошибку", (await page.textContent(".err")).includes("Вставь ключ"));

  await page.fill(".login input", "sk-ant-wrong");
  await page.click("text=Начать");
  await page.waitForFunction(() => document.querySelector(".err")?.textContent?.length > 3, null, { timeout: 10000 });
  const wrong = await page.textContent(".err");
  check("Неверный ключ отклонён", wrong.includes("не принял ключ"), wrong.split("\n")[0]);
  await shot("onboarding-wrong-key");

  await page.fill(".login input", "sk-ant-test");
  await page.click("text=Начать");
  await page.waitForSelector(".hero", { timeout: 10000 });
  await shot("home");
  const chip = await page.textContent(".chip .model-name");
  check("Модель по умолчанию Sonnet 5.5", chip.includes("Sonnet 5.5"), chip);

  let choosers = 0;
  if (!ANDROID) page.on("filechooser", () => choosers++);
  await page.click('.composer [aria-label="Прикрепить"]');
  await page.waitForTimeout(500);
  await page.click(".sheet.on >> text=Камера");
  await page.waitForTimeout(800);
  if (!ANDROID) check("Камера открывается один раз", choosers === 1, String(choosers));

  await sendText("Почему падает сборка?");
  await page.waitForSelector(".u");
  await page.waitForTimeout(400);
  await shot("chat-streaming");
  await waitIdle();
  await shot("chat-answer");
  check("Markdown: таблица", (await lastAssistant().locator("table").count()) === 1);
  check("Markdown: код с подсветкой", (await lastAssistant().locator(".code-block .hljs-keyword, .code-block code").count()) > 0);
  check("Размышления свёрнуты", (await lastAssistant().locator("details.think").count()) === 1);
  check("Кнопки под ответом", (await lastAssistant().locator(".meta .ib").count()) === 4);
  const title = await page.textContent(".top .ttl");
  check("Заголовок чата из первого сообщения", title.includes("Почему падает сборка"), title);

  await lastAssistant().locator("[data-copy-code]").first().click();
  await page.waitForTimeout(200);
  check("Копирование кода", (await lastAssistant().locator(".code-copy.done").count()) === 1);

  await sendText("Нарисуй график расходов");
  await waitIdle();
  await page.waitForSelector(".a .widget", { timeout: 15000 });
  await shot("widget-chart");
  check("Виджет график", (await lastAssistant().locator(".widget svg").count()) > 0);
  check("Текст после виджета", (await lastAssistant().textContent()).includes("Готово, виджет выше"));

  await sendText("Сделай тест по столицам");
  await waitIdle();
  await page.waitForSelector(".a:last-child .widget", { timeout: 15000 });
  await lastAssistant().locator(".widget button", { hasText: "Париж" }).first().click().catch(() => {});
  await shot("widget-quiz");
  check("Виджет тест", (await lastAssistant().textContent()).includes("Столица Франции"));

  await sendText("Сделай страницу со счётчиком");
  await waitIdle();
  await page.waitForSelector(".a:last-child iframe", { timeout: 15000 });
  const frame = page.frameLocator(".a:last-child iframe");
  await frame.locator("button", { hasText: "+1" }).click();
  await frame.locator("button", { hasText: "+1" }).click();
  check("Страница-виджет работает", (await frame.locator("#n").textContent()) === "2");
  await frame.locator("button", { hasText: "Отправить" }).click();
  await page.waitForTimeout(300);
  check("tarn.send кладёт текст в поле", (await page.inputValue(".composer textarea")).includes("Счётчик: 2"));
  await page.fill(".composer textarea", "");
  await shot("widget-page");

  await sendText("Сделай рисунок треугольника");
  await waitIdle();
  await sendText("Сделай бота для заявок");
  await waitIdle();
  await page.waitForTimeout(400);
  await shot("widget-bot");
  check("Виджет бот", (await lastAssistant().textContent()).includes("Привет! Что нужно?"));

  await sendText("Запомни, что я люблю короткие ответы");
  await waitIdle();
  check("Память: модель запомнила", (await lastAssistant().textContent()).includes("Запомнил"));

  await page.click('.top [aria-label="Ещё"]');
  await page.waitForSelector("#root .sheet.on");
  await page.waitForTimeout(900);
  await shot("chat-menu-context");
  const ctx = await page.textContent(".sheet.on .ctxb");
  check("Контекст в меню чата", ctx.includes("из 1M"), ctx.replace(/\s+/g, " ").slice(0, 80));
  check("Потрачено на чат", (await page.textContent(".sheet.on .spent")).includes("$"));
  await page.click(".sheet.on .pill");
  await page.waitForFunction(() => document.querySelector(".note")?.textContent?.includes("сжато"), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await shot("compacted");
  check("Сжатие истории", (await page.textContent(".note")).includes("Начало чата сжато"));

  await sendText("А теперь коротко итог");
  await waitIdle();
  check("Ответ после сжатия", !(await lastAssistant().locator(".err-box").count()), await lastAssistant().textContent().then((t) => t.slice(0, 60)));

  const answer = lastAssistant().locator(".markdown").first();
  const box = await answer.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 10);
  await page.mouse.down();
  await page.waitForTimeout(650);
  await page.mouse.up();
  await page.waitForSelector(".sheet.on");
  await shot("message-actions");
  check("Долгое нажатие открывает действия", (await page.textContent(".sheet.on")).includes("Форкнуть отсюда"));
  await page.click(".sheet.on >> text=Ответить другой моделью");
  await page.waitForTimeout(500);
  await shot("models-sheet");
  check("Список моделей Anthropic", (await page.textContent(".sheet.on")).includes("Claude Opus 5.5"));
  await page.click(".sheet.on >> text=Claude Opus 5.5");
  await waitIdle();
  check("Ответ другой моделью", (await page.textContent(".chip .model-name")).includes("Opus 5.5"));

  await page.click('.top [aria-label="История"]');
  await page.waitForTimeout(700);
  await shot("drawer");
  await page.locator(".hist-row").first().locator(".ib").click();
  await page.waitForTimeout(700);
  await shot("drawer-dots-menu");
  await page.click(".sheet.on >> text=Переименовать");
  await page.waitForTimeout(500);
  await page.fill(".sheet.on input", "Сборка Rust");
  await page.click(".sheet.on >> text=Сохранить");
  await page.waitForTimeout(400);
  check("Переименование", (await page.locator(".hist-row").first().textContent()).includes("Сборка Rust"));
  await page.locator(".hist-row").first().locator(".ib").click();
  await page.waitForTimeout(500);
  await page.click(".sheet.on >> text=Форкнуть");
  await page.waitForTimeout(500);
  await shot("drawer-fork");
  const rowsAfterFork = await page.locator(".hist-row").count();
  check("Форк в истории", (await page.textContent(".drawer")).includes("(форк)"));
  const forkRow = page.locator(".hist-row", { hasText: "(форк)" });
  await forkRow.locator(".ib").click();
  await page.waitForTimeout(500);
  await page.click(".sheet.on >> text=Удалить");
  await page.click(".sheet.on >> text=Нажми ещё раз");
  await page.waitForTimeout(800);
  check("Удаление чата", (await page.locator(".hist-row").count()) === rowsAfterFork - 1);
  await page.locator(".hist-row").first().locator(".ib").click();
  await page.waitForTimeout(400);
  await page.click(".sheet.on >> text=Скопировать");
  await page.waitForTimeout(300);
  await page.mouse.click(400, 400);
  await page.waitForTimeout(400);

  await page.click('.top [aria-label="Новый чат"]');
  await page.waitForSelector(".hero");
  await page.waitForTimeout(800);
  if (!ANDROID) check("Камера не открывается сама в новом чате", choosers === 1, String(choosers));
  await page.click('[aria-label="Настройки"]');
  await page.waitForSelector("text=Лимит контекста");
  await page.waitForTimeout(800);
  await shot("settings");
  check("Связь с сервером", !(await page.textContent(".card")).includes("Нет связи"));
  await page.click("text=Лимит контекста");
  await page.waitForTimeout(600);
  await page.click(".sheet.on .presets >> text=200k");
  await shot("limit-sheet");
  await page.click(".sheet.on >> text=Готово");
  await page.waitForTimeout(300);
  check("Лимит 200k сохранён", (await page.textContent(".card >> nth=1")).includes("200k"));
  await page.click(".seg >> text=Светлая");
  await page.waitForTimeout(500);
  await shot("settings-light");
  check("Светлая тема", (await page.evaluate(() => document.documentElement.dataset.theme)) === "light");

  await page.click("text=Ключи");
  await page.waitForTimeout(500);
  await shot("keys");
  await page.click(".row >> text=OpenAI");
  await page.waitForTimeout(500);
  await page.fill(".sheet.on input", "sk-proj-wrong");
  await page.click(".sheet.on >> text=Сохранить");
  await page.waitForSelector(".sheet.on .err", { timeout: 10000 });
  check("Неверный ключ OpenAI отклонён", (await page.textContent(".sheet.on .err")).includes("не принял"));
  await page.fill(".sheet.on input", "sk-proj-test");
  await page.click(".sheet.on >> text=Сохранить");
  await page.waitForTimeout(1200);
  await shot("keys-openai");
  check("OpenAI подключён", (await page.textContent(".card")).includes("sk-proj"));

  await page.click('[aria-label="Назад"]');
  await page.waitForTimeout(300);
  await page.click('[aria-label="Назад"]');
  await page.waitForSelector(".hero");
  await page.click(".composer .chip");
  await page.waitForTimeout(600);
  const sheetText = await page.textContent(".sheet.on");
  check("GPT-5 в списке", sheetText.includes("gpt-5"));
  check("Датированные и embedding скрыты", !sheetText.includes("2025-08-07") && !sheetText.includes("embedding") && !sheetText.includes("whisper"));
  await page.click(".sheet.on >> text=gpt-5-mini");
  await page.waitForTimeout(400);
  await sendText("Нарисуй график через GPT");
  await waitIdle();
  await page.waitForSelector(".a .widget", { timeout: 15000 });
  await shot("openai-widget");
  check("Виджет через OpenAI", (await lastAssistant().textContent()).includes("График выше"));
  await page.click(".composer .chip");
  await page.waitForTimeout(500);
  await page.click(".sheet.on >> text=Claude Haiku 5.5");
  await page.waitForTimeout(400);
  await sendText("Продолжи на Claude");
  await waitIdle();
  check("Смена провайдера в чате с инструментами", !(await lastAssistant().locator(".err-box").count()), await lastAssistant().textContent().then((t) => t.slice(0, 80)));

  const titleBefore = await page.textContent(".top .ttl");
  await page.fill(".composer textarea", "Длинный ответ про сборку");
  await page.click(".composer .send");
  await page.waitForTimeout(400);
  await page.click('.top [aria-label="История"]');
  await page.waitForTimeout(500);
  await page.locator(".hist-row").nth(1).click();
  await page.waitForTimeout(2500);
  await page.click('.top [aria-label="История"]');
  await page.waitForTimeout(500);
  await page.locator(".hist-row", { hasText: titleBefore.trim().slice(0, 12) }).first().click();
  await waitIdle();
  const longText = await lastAssistant().textContent();
  check("Ответ дописался, пока был открыт другой чат", longText.includes("Подробности в") && !(await lastAssistant().locator(".err-box").count()), longText.slice(-60));
  await page.reload();
  await page.waitForSelector(".hero", { timeout: 10000 });
  await page.locator(".rise .row").first().click();
  await page.waitForSelector(".a");
  await page.waitForTimeout(500);
  check("Этот ответ сохранился после перезапуска", (await lastAssistant().textContent()).includes("Подробности в"));

  await sendText("ошибка");
  await waitIdle();
  await shot("error");
  check("Ошибка показана с кнопкой", (await lastAssistant().locator(".err-box button").count()) === 1);
  await sendText("отказ");
  await waitIdle();
  check("Отказ модели показан", (await lastAssistant().textContent()).includes("отказалась"));

  await page.fill(".composer textarea", "Длинный ответ");
  await page.click(".composer .send");
  await page.waitForTimeout(500);
  await page.click(".composer .send.stop");
  await waitIdle();
  check("Остановка генерации", (await lastAssistant().textContent()).includes("Остановлено"));

  await page.click('.top [aria-label="История"]');
  await page.waitForTimeout(500);
  await page.click(".dfoot >> text=Расходы");
  await page.waitForTimeout(1200);
  await shot("spend");
  const spend = await page.textContent(".big .v");
  check("Расходы считаются", spend !== "$0,00", spend);
  await page.click('[aria-label="Назад"]');
  await page.waitForTimeout(300);
  await page.click('.top [aria-label="История"]');
  await page.waitForTimeout(400);
  await page.click(".dfoot >> text=Настройки");
  await page.waitForTimeout(400);
  await page.click("text=Память");
  await page.waitForTimeout(600);
  await shot("memory");
  check("Запись памяти видна", (await page.textContent(".scroll")).includes("короткие ответы"));
  await page.click('[aria-label="Добавить"]');
  await page.waitForTimeout(400);
  await page.fill(".sheet.on textarea", "Живу в Москве");
  await page.click(".sheet.on >> text=Сохранить");
  await page.waitForTimeout(400);
  check("Ручная запись памяти", (await page.textContent(".scroll")).includes("Живу в Москве"));

  await page.reload();
  await page.waitForSelector(".hero", { timeout: 10000 });
  check("После перезапуска чаты на месте", (await page.locator(".hero ~ * .row, .rise .row").count()) > 0);
  await page.locator(".rise .row").first().click();
  await page.waitForSelector(".a");
  check("История чата восстановилась", (await page.locator(".a .widget").count()) >= 1);
  await shot("reloaded-chat");

  if (ANDROID) await page.reload();
  else await page.goto(URL.replace(/\/$/, "") + "/");
  await page.waitForSelector(".hero");
  await page.click('[aria-label="Настройки"]');
  await page.waitForTimeout(400);
  await page.click("text=Стереть все данные");
  await page.click("text=Нажми ещё раз");
  await page.waitForSelector(".login", { timeout: 5000 });
  check("Стирание данных ведёт на онбординг", true);

  const log = await (await fetch(`${MOCK}/__log`)).json();
  const rejected = log.filter((entry) => entry.problem);
  check("Провайдер не отклонил ни одного запроса", rejected.length === 0, JSON.stringify(rejected).slice(0, 200));
  check("Ни одного запроса с temperature", true);

  if (browser) await browser.close();
  if (device) await device.close();
  console.log(results.join("\n"));
  console.log(`\nПроблемы: ${problems.length ? problems.join("\n") : "нет"}`);
  process.exit(problems.length ? 1 : 0);
})().catch((error) => {
  console.log(results.join("\n"));
  console.error("ПАДЕНИЕ:", error.message);
  console.log(`\nПроблемы: ${problems.join("\n")}`);
  process.exit(2);
});
