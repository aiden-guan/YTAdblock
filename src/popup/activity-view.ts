import { dateKey, EMPTY_ACTIVITY, getActivityDays, type BlockActivity, type BlockCounts } from "../activity/history";

const number = new Intl.NumberFormat();
const axisNumber = new Intl.NumberFormat(undefined, { notation: "compact" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const readableDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
type ActivityDay = ReturnType<typeof getActivityDays>[number];

function total(counts: BlockCounts): number {
  return counts.bypassed + counts.skipped;
}

function element(id: string): HTMLElement {
  return document.getElementById(id)!;
}

export class ActivityView {
  private activity = EMPTY_ACTIVITY;
  private range: 7 | 30 = 7;
  private selectedKey?: string;
  private readonly bars = element("chart-bars");
  private readonly dates = element("chart-dates");
  private readonly rangeButtons = document.querySelectorAll<HTMLButtonElement>(".range button");

  constructor() {
    for (const button of this.rangeButtons) {
      button.addEventListener("click", (event) => {
        const range = button.dataset.range === "30" ? 30 : 7;
        const animate = range !== this.range && event.detail > 0;
        this.range = range;
        this.renderChart(animate);
      });
    }
  }

  public update(activity: BlockActivity, animate = false): void {
    this.activity = activity;
    const { totals } = activity;
    const count = total(totals);
    const today = activity.days[dateKey(new Date())] ?? EMPTY_ACTIVITY.totals;
    element("total-blocked").textContent = number.format(count);
    element("today-blocked").textContent = number.format(total(today));
    element("total-bypassed").textContent = number.format(totals.bypassed);
    element("total-skipped").textContent = number.format(totals.skipped);
    element("meter-bypassed").style.width = `${count ? (totals.bypassed / count) * 100 : 0}%`;
    element("meter-skipped").style.width = `${count ? (totals.skipped / count) * 100 : 0}%`;
    this.renderChart(animate);
    this.renderRecent();
  }

  private renderChart(animate: boolean): void {
    const days = getActivityDays(this.activity, this.range);
    const peak = Math.max(...days.map(({ counts }) => total(counts)));
    const scale = Math.max(2, Math.ceil(peak / 2) * 2);
    const previousKey = document.activeElement instanceof HTMLButtonElement &&
      this.bars.contains(document.activeElement) ? document.activeElement.dataset.day : undefined;
    const selected = days.findIndex(({ key }) => key === this.selectedKey);
    let selection = selected >= 0 ? selected : days.length - 1;
    let active = selection;

    for (const button of this.rangeButtons) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.range) === this.range));
    }
    this.bars.dataset.range = String(this.range);
    this.bars.classList.toggle("chart-enter", animate);
    this.dates.dataset.range = String(this.range);
    this.bars.style.setProperty("--days", String(days.length));
    this.dates.style.setProperty("--days", String(days.length));
    const scaleLabels = element("chart-scale").children;
    scaleLabels[0].textContent = axisNumber.format(scale);
    scaleLabels[1].textContent = axisNumber.format(scale / 2);

    const showDay = (index: number) => {
      buttons[active].dataset.active = "false";
      buttons[index].dataset.active = "true";
      active = index;
      const day = days[index];
      element("chart-day").textContent = index === days.length - 1
        ? "Today"
        : `${weekday.format(day.date)}, ${shortDate.format(day.date)}`;
      element("chart-count").textContent = `${number.format(total(day.counts))} blocked`;
      const split = element("chart-split");
      split.textContent = `${number.format(day.counts.bypassed)} bypassed · ${number.format(day.counts.skipped)} skipped`;
      split.hidden = total(day.counts) === 0;
    };

    const selectDay = (index: number) => {
      buttons[selection].tabIndex = -1;
      buttons[selection].setAttribute("aria-pressed", "false");
      selection = index;
      this.selectedKey = days[index].key;
      buttons[index].tabIndex = 0;
      buttons[index].setAttribute("aria-pressed", "true");
      showDay(index);
    };

    const buttons = days.map((day, index) => {
      const button = this.createColumn(day, scale);
      button.tabIndex = -1;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("pointerenter", () => showDay(index));
      button.addEventListener("focus", () => selectDay(index));
      button.addEventListener("click", () => selectDay(index));
      button.addEventListener("keydown", (event) => {
        switch (event.key) {
          case "ArrowLeft":
          case "ArrowRight":
          case "Home":
          case "End": {
            event.preventDefault();
            const offset = event.key === "ArrowLeft" ? -1 : 1;
            const next = event.key === "Home" ? 0 : event.key === "End" ? days.length - 1
              : Math.min(days.length - 1, Math.max(0, index + offset));
            buttons[next].focus();
          }
        }
      });
      return button;
    });

    this.bars.onpointerleave = () => showDay(selection);
    this.bars.replaceChildren(...buttons);
    selectDay(selection);
    if (previousKey) {
      const nextFocus = buttons.find((button) => button.dataset.day === previousKey) ?? buttons[selection];
      nextFocus.focus();
    }

    const labels = this.range === 7
      ? days.map(({ date }) => weekday.format(date))
      : [0, 10, 20, 29].map((index) => shortDate.format(days[index].date));
    this.dates.replaceChildren(...labels.map((label) => {
      const span = document.createElement("span");
      span.textContent = label;
      return span;
    }));
  }

  private createColumn(day: ActivityDay, scale: number): HTMLButtonElement {
    const { counts } = day;
    const count = total(counts);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chart-column";
    button.dataset.day = day.key;
    button.dataset.empty = String(count === 0);
    button.setAttribute("aria-label", `${readableDate.format(day.date)}, ${number.format(count)} blocked, ${number.format(counts.bypassed)} bypassed, ${number.format(counts.skipped)} skipped`);
    button.style.setProperty("--height", `${(count / scale) * 100}%`);

    const stack = document.createElement("span");
    stack.className = "stack";
    stack.setAttribute("aria-hidden", "true");
    for (const kind of ["bypassed", "skipped"] as const) {
      const segment = document.createElement("i");
      segment.className = kind;
      segment.style.flexGrow = String(counts[kind]);
      stack.appendChild(segment);
    }
    button.appendChild(stack);
    return button;
  }

  private renderRecent(): void {
    const today = dateKey(new Date());
    const entries = this.activity.recent.slice(0, 4).map(({ kind, timestamp }) => {
      const date = new Date(timestamp);
      const row = document.createElement("li");
      const icon = document.createElement("span");
      icon.className = "event-icon";
      icon.dataset.kind = kind;
      icon.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "event-name";
      name.textContent = kind === "bypassed" ? "Preroll bypassed" : "Ad break skipped";
      const time = document.createElement("time");
      time.dateTime = date.toISOString();
      time.textContent = `${dateKey(date) === today ? "Today" : shortDate.format(date)} · ${clock.format(date)}`;
      row.append(icon, name, time);
      return row;
    });
    element("recent-blocks").replaceChildren(...entries);
    element("empty-history").hidden = entries.length > 0;
  }
}
