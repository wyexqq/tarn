const numbers = new Intl.NumberFormat("ru-RU");

export function formatK(tokens: number): string {
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1).replace(".", ",")}M`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(Math.max(0, Math.round(tokens)));
}

export function formatCost(cost: number): string {
  if (cost <= 0) {
    return "$0";
  }
  if (cost < 0.01) {
    return `$${cost.toFixed(4).replace(".", ",")}`;
  }
  if (cost < 1) {
    return `$${cost.toFixed(3).replace(".", ",")}`;
  }
  return formatMoney(cost);
}

export function formatMoney(cost: number): string {
  const fixed = cost.toFixed(2).replace(".", ",");
  const [whole, part] = fixed.split(",");
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ")},${part}`;
}

export function formatNumber(value: number): string {
  return numbers.format(value).replace(/ /g, " ");
}

function startOfDay(moment: number): number {
  const date = new Date(moment);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY = 86_400_000;

export function dayGroup(moment: number, now = Date.now()): string {
  const diff = startOfDay(now) - startOfDay(moment);
  if (diff <= 0) {
    return "Сегодня";
  }
  if (diff <= DAY) {
    return "Вчера";
  }
  if (diff < 7 * DAY) {
    return "Неделя";
  }
  if (diff < 31 * DAY) {
    return "Месяц";
  }
  return "Раньше";
}

export function shortWhen(moment: number, now = Date.now()): string {
  const group = dayGroup(moment, now);
  if (group === "Сегодня") {
    return new Date(moment).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  }
  if (group === "Вчера") {
    return "вчера";
  }
  return new Date(moment).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

export function titleFrom(text: string): string {
  const line = text.split("\n").map((part) => part.trim()).find(Boolean) ?? "";
  const clean = line.replace(/\s+/g, " ");
  if (!clean) {
    return "Новый чат";
  }
  return clean.length > 60 ? `${clean.slice(0, 60)}…` : clean;
}

export function pluralRu(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) {
    return one;
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return few;
  }
  return many;
}
