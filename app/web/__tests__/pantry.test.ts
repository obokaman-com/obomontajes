import { describe, expect, test } from "vitest";
import {
  type Material,
  type PantryItem,
  type PantryView,
  dateRange,
  dayCount,
  foundDates,
  dayTitle,
  gaugeAt,
  merge,
  moreCount,
  orderFor,
  parseSeconds,
  secondsText,
  placesText,
  restore,
  sample,
  shorter,
  star,
  seenAll,
  taskRows,
  toggle,
  verdictText,
  whatFor,
} from "../pantry.ts";

const it_ = (uuid: string, pantry: boolean | null, sure = false): PantryItem => ({
  uuid,
  kind: "photo",
  thumb: `/media?p=${uuid}`,
  pantry,
  sure,
  group: null,
  best: false,
  duration: null,
});

const view = (over: Partial<PantryView> = {}): PantryView => ({
  kind: "trailer",
  target_s: 60,
  fit: 15,
  total: 40,
  photos: 30,
  videos: 10,
  count: 2,
  sure: 1,
  verdict: "short",
  ok: false,
  days: [
    { day: "2026-09-24", total: 20, count: 2, items: [it_("A", true, true), it_("B", true), it_("C", false), it_("D", null)] },
    { day: "2026-09-25", total: 20, count: 0, items: [it_("E", false)] },
  ],
  ...over,
});

describe("the sentence under the meter", () => {
  test("short, just and plenty, with what fits and how many there are", () => {
    expect(verdictText(view({ count: 22, verdict: "short" }))).toEqual({
      tone: "amber",
      text: "Se queda corto para un tráiler de 60 s: caben unos 15 planos y para elegir bien conviene tener al menos 30.",
    });
    expect(verdictText(view({ count: 32, verdict: "just" }))).toEqual({
      tone: "text",
      text: "Justo para un tráiler de 60 s: caben unos 15 planos y entrará casi todo lo que hay.",
    });
    expect(verdictText(view({ kind: "summary", target_s: 180, fit: 45, count: 150, verdict: "plenty" }))).toEqual({
      tone: "sea",
      text: "De sobra para un resumen de 3 min: caben unos 45 planos y con 150 puedo quedarme con los mejores.",
    });
  });

  test("a length that is neither a trailer nor a summary in whole minutes is «un vídeo de N s»", () => {
    expect(whatFor("trailer", 60)).toBe("un tráiler de 60 s");
    expect(whatFor("summary", 180.0)).toBe("un resumen de 3 min");
    expect(whatFor("summary", 90)).toBe("un vídeo de 90 s");
    expect(whatFor("summary", 60)).toBe("un vídeo de 60 s");
  });

  test("«Hazlo de…» offers two thirds of the length", () => {
    expect(shorter(60)).toEqual({ seconds: 40, label: "Hazlo de 40 s" });
    expect(shorter(180)).toEqual({ seconds: 120, label: "Hazlo de 2 min" });
    expect(shorter(45)).toEqual({ seconds: 30, label: "Hazlo de 30 s" });
  });

  test("the meter's mark: Corto up to 2× what fits, Justo to 3×, De sobra to 6×", () => {
    expect(gaugeAt(15, 15)).toBeCloseTo(100 / 6);
    expect(gaugeAt(30, 15)).toBeCloseTo(100 / 3);
    expect(gaugeAt(45, 15)).toBeCloseTo(50);
    expect(gaugeAt(500, 15)).toBe(100);
    expect(gaugeAt(3, 0)).toBe(100);
  });
});

describe("a tap changes the view at once, as tm will", () => {
  test("tapping an item inside takes it out and drops its star; the counts and the verdict follow", () => {
    const v = toggle(view(), "A");
    expect(v.days[0].items[0]).toMatchObject({ pantry: false, sure: false });
    expect([v.count, v.sure, v.days[0].count, v.verdict]).toEqual([1, 0, 1, "short"]);
    expect(orderFor(view(), "A", "toggle")).toBe("remove");
  });

  test("tapping an item outside or undecided puts it in", () => {
    const v = toggle(toggle(view(), "C"), "D");
    expect(v.days[0].items.map((i) => i.pantry)).toEqual([true, true, true, true]);
    expect([v.count, v.days[0].count]).toEqual([4, 4]);
    expect(orderFor(view(), "D", "toggle")).toBe("add");
  });

  test("the star brings an item outside in; taking it off keeps the item in", () => {
    const v = star(view(), "E");
    expect(v.days[1].items[0]).toMatchObject({ pantry: true, sure: true });
    expect([v.count, v.sure, v.days[1].count]).toEqual([3, 2, 1]);
    expect(orderFor(view(), "E", "star")).toBe("sure");
    const off = star(view(), "A");
    expect(off.days[0].items[0]).toMatchObject({ pantry: true, sure: false });
    expect([off.count, off.sure]).toEqual([2, 0]);
    expect(orderFor(view(), "A", "star")).toBe("unsure");
  });

  test("the verdict moves with the count, against tm's fit", () => {
    const full = view({ fit: 1, count: 2, verdict: "just" });
    expect(toggle(full, "C").verdict).toBe("plenty");
    expect(toggle(full, "A").verdict).toBe("short");
  });

  test("a refused tap is undone by putting the item back as it was", () => {
    const before = view();
    const tapped = toggle(before, "A");
    expect(restore(tapped, "A", before)).toEqual(before);
  });

  test("an unknown uuid changes nothing", () => {
    expect(toggle(view(), "Z")).toEqual(view());
  });

  test("tm's answer updates the numbers and the flags but keeps the thumbnails on screen where they are", () => {
    const local = toggle(view(), "B"); // B taken out: tm's limited list may not carry it any more
    const server = view({
      count: 1,
      sure: 1,
      days: [
        { day: "2026-09-24", total: 20, count: 1, items: [it_("A", true, true), it_("Q", true)] },
        { day: "2026-09-26", total: 3, count: 0, items: [it_("N", false)] },
      ],
    });
    const m = merge(local, server);
    expect(m.count).toBe(1);
    expect(m.days.map((d) => d.day)).toEqual(["2026-09-24", "2026-09-25", "2026-09-26"]);
    expect(m.days[0].items.map((i) => i.uuid)).toEqual(["A", "B", "C", "D"]);
    expect(m.days[0].items[1].pantry).toBe(false); // still dimmed, can be tapped back
    expect(m.days[0].count).toBe(1);
  });

  test("under a filter, tm's `matching` comes along, and a day tm leaves out has nothing more that passes", () => {
    const local = view();
    const server = view({ days: [{ day: "2026-09-24", total: 20, count: 2, matching: 2, items: [it_("A", true, true), it_("B", true)] }] });
    const m = merge(local, server);
    expect(m.days.map((d) => [d.day, d.matching])).toEqual([
      ["2026-09-24", 2],
      ["2026-09-25", 0],
    ]);
  });
});

describe("words for the screens", () => {
  test("a day as its weekday and number", () => {
    expect(dayTitle("2026-09-24")).toBe("Jueves 24");
    expect(dayTitle("2026-09-27")).toBe("Domingo 27");
    expect(dayTitle("2026-03-29")).toBe("Domingo 29"); // the night the clocks change
  });

  test("the dates found, from one day to a range over two years", () => {
    expect(dateRange("2026-09-23", "2026-09-29")).toBe("del 23 al 29 de septiembre de 2026");
    expect(dateRange("2026-09-30", "2026-10-02")).toBe("del 30 de septiembre al 2 de octubre de 2026");
    expect(dateRange("2025-12-30", "2026-01-02")).toBe("del 30 de diciembre de 2025 al 2 de enero de 2026");
    expect(dateRange("2026-09-23", "2026-09-23")).toBe("del 23 de septiembre de 2026");
  });

  test("loose days, counted and spanned by year; a single range as before", () => {
    const cumples: [string, string][] = [["2016-04-02", "2016-04-03"], ["2018-04-28", "2018-04-28"], ["2026-05-23", "2026-05-23"]];
    expect(foundDates({ date_from: "2016-04-02", date_to: "2026-05-23", days: cumples })).toBe("de 4 días sueltos, entre 2016 y 2026");
    expect(foundDates({ date_from: "2026-04-02", date_to: "2026-05-23", days: [["2026-04-02", "2026-04-02"], ["2026-05-23", "2026-05-23"]] })).toBe(
      "de 2 días sueltos de 2026",
    );
    expect(foundDates({ date_from: "2026-09-23", date_to: "2026-09-29", days: [] })).toBe("del 23 al 29 de septiembre de 2026");
    expect(foundDates({ date_from: "2026-09-23", date_to: "2026-09-29" })).toBe("del 23 al 29 de septiembre de 2026");
    expect(dayCount({ date_from: "2016-04-02", date_to: "2026-05-23", days: cumples })).toBe(4);
    expect(dayCount({ date_from: "2026-09-23", date_to: "2026-09-29" })).toBe(7);
  });

  test("the places, joined the Spanish way", () => {
    expect(placesText(["Marrakech", "Agafay", "Esauira"])).toBe("Marrakech, Agafay y Esauira");
    expect(placesText(["Roma"])).toBe("Roma");
    expect(placesText(["Menorca", "Ibiza"])).toBe("Menorca e Ibiza");
    expect(placesText([])).toBe("");
  });

  test("the four tasks of the material, each with how many of how many", () => {
    const m: Material = {
      videos: 40, downloaded: 28, described_videos: 11, photos: 90, grouped: 30, described_photos: 0,
      musts: 3, musts_found: 1, pantry: 0, sure: 0, ok: false, places: [], date_from: "2026-06-02", date_to: "2026-06-06",
    };
    expect(taskRows(m)).toEqual([
      { label: "Descargar los vídeos de iCloud", done: 28, total: 40 },
      { label: "Describir cada vídeo, segundo a segundo", done: 11, total: 40 },
      { label: "Agrupar las fotos casi iguales", done: 30, total: 90 },
      { label: "Buscar lo que no puede faltar", done: 1, total: 3 },
    ]);
    expect(seenAll(m)).toBeNull(); // one unfinished: the four stay
    const done = { ...m, downloaded: 40, described_videos: 40, grouped: 90, musts_found: 3 };
    expect(seenAll(done)).toBe("Lo he visto todo: 40 vídeos y 90 fotos");
    expect(seenAll({ ...done, videos: 1, downloaded: 1, described_videos: 1, photos: 0, grouped: 0 })).toBe("Lo he visto todo: 1 vídeo");
    expect(seenAll({ ...done, videos: 0, downloaded: 0, described_videos: 0, photos: 1, grouped: 1 })).toBe("Lo he visto todo: 1 foto");
  });

  test("the thumbnails of what was found take from every day in turn", () => {
    expect(sample(view(), 3).map((i) => i.uuid)).toEqual(["A", "E", "B"]);
    expect(sample(view(), 14)).toHaveLength(5);
  });

  test("«+N más» counts what was found and is not in the sample; nothing more, no tile", () => {
    expect(moreCount(120, 14)).toBe(106);
    expect(moreCount(14, 14)).toBe(0);
    expect(moreCount(5, 14)).toBe(0);
  });

  test("«Otra duración» takes the seconds the user writes, as the server accepts them", () => {
    expect(parseSeconds("45")).toBe(45);
    expect(parseSeconds(" 90 ")).toBe(90);
    expect(parseSeconds("12,5")).toBe(12.5);
    for (const bad of ["", "  ", "0", "-3", "abc", "45s", "36001", "Infinity"]) expect(parseSeconds(bad), bad).toBeNull();
    expect(parseSeconds("1.200"), "a thousands point, not 1,2 s").toBeNull();
    expect(parseSeconds("12.5")).toBe(12.5);
    expect(parseSeconds("36000")).toBe(36000);
  });

  test("«Otra duración» on its card: in minutes from two up, as the header says it; under two, in seconds as written", () => {
    expect(secondsText("200")).toBe("3 min 20 s");
    expect(secondsText("192")).toBe("3 min 12 s");
    expect(secondsText("180")).toBe("3 min");
    expect(secondsText("120")).toBe("2 min");
    expect(secondsText("90,4")).toBe("90,4 segundos");
    expect(secondsText("45")).toBe("45 segundos");
    expect(secondsText(" 12,5 ")).toBe("12,5 segundos");
  });
});
