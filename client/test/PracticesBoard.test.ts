import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PracticeState, PracticesResponse } from "@satlink/shared";
import { getToken } from "../src/api/token";
import { PRACTICES_POLL_MS } from "../src/lib/practices";
import PracticesBoard from "../src/views/PracticesBoard.vue";
import { syntheticPractices, type PracticesScenario } from "../dev/seed";

const fetchMock = vi.fn();
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const mounted: Array<{ unmount(): void }> = [];
type Ok = Extract<PracticesResponse, { kind: "ok" }>;

const seed = (s: PracticesScenario = "ok") => syntheticPractices(s) as Ok;

// The Undefined rendering is tested on a made-up column, not on a real practice: which
// practices are undecided changes as tickets land, the not_defined branch does not.
const UNDEFINED = "Pilot";
function withUndefinedColumn(s: Ok): Ok {
  s.columns.push({
    id: "pilot",
    column: UNDEFINED,
    state: "not_defined",
    fix: null,
    decidedBy: "SATL-0",
    missingCells: 0,
    unreadableCells: 0,
  });
  for (const r of s.rows) {
    r.cells.pilot = { state: "not_defined", evidence: "undecided", observedAt: "x" };
  }
  s.kpis.fullyCovered.excludedColumns = s.columns
    .filter((c) => c.state !== "defined")
    .map((c) => c.column);
  return s;
}

async function board(body: unknown = seed()) {
  fetchMock.mockImplementation(() => Promise.resolve(json(200, body)));
  const w = mount(PracticesBoard);
  mounted.push(w);
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  sessionStorage.clear();
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const mark = (w: Awaited<ReturnType<typeof board>>, repo: string, column: string) =>
  w.get(`tr[data-repo='${repo}']`).find(`.mark[aria-label^='${repo}, ${column}:']`);

// A seed with one row whose every defined cell is `state`, to look at a state alone.
function oneState(state: PracticeState): Ok {
  const s = seed();
  s.rows = [
    {
      repo: "repo-solo",
      kind: "service",
      cells: Object.fromEntries(
        s.columns.map((c) => [
          c.id,
          { state: c.state === "defined" ? state : c.state, evidence: "ev", observedAt: "x" },
        ]),
      ),
    },
  ];
  return s;
}

describe("cell states", () => {
  const EXPECT = {
    present: { glyph: "✓", tone: "ok", words: "Present" },
    stale: { glyph: "!", tone: "warn", words: "Stale" },
    missing: { glyph: "✕", tone: "bad", words: "Missing" },
    not_applicable: { glyph: "–", tone: "neutral", words: "Not applicable" },
    unreadable: { glyph: "?", tone: "neutral", words: "Unreadable" },
  } as const;

  for (const [state, want] of Object.entries(EXPECT)) {
    test(`${state} has its own glyph, words and tone`, async () => {
      const w = await board(oneState(state as PracticeState));
      const cell = mark(w, "repo-solo", "PR");
      expect(cell.attributes("data-state")).toBe(state);
      expect(cell.text()).toBe(want.glyph);
      expect(cell.classes()).toContain(`tone-${want.tone}`);
      expect(cell.attributes("title")).toContain(want.words);
      expect(cell.attributes("aria-label")).toContain(want.words);
    });
  }

  test("an undefined column is Undefined for every row and names its ticket", async () => {
    const w = await board(withUndefinedColumn(seed()));
    const heads = w.findAll("thead th").map((h) => h.text());
    expect(heads.filter((h) => h.includes("undefined (SATL-0)"))).toHaveLength(1);
    for (const r of w.findAll("tbody tr")) {
      const m = r.find(`.mark[aria-label*=', ${UNDEFINED}:']`);
      expect(m.attributes("data-state")).toBe("not_defined");
      expect(m.text()).toBe("○");
      expect(m.attributes("title")).toContain("Undefined");
      expect(m.classes()).toContain("tone-neutral");
    }
  });

  test("a not_implemented column is drawn as that, whatever a row stored", async () => {
    const s = seed();
    s.columns = s.columns.map((c) => (c.id === "wiki" ? { ...c, state: "not_implemented" } : c));
    s.rows[0]!.cells.wiki!.state = "missing";
    const w = await board(s);
    const m = mark(w, "repo-alpha", "Wiki");
    expect(m.attributes("data-state")).toBe("not_implemented");
    expect(m.classes()).not.toContain("tone-bad");
    expect(m.text()).toBe("◇");
    expect(m.attributes("title")).toContain("Not implemented");
    expect(w.text()).toContain("not implemented yet");
  });

  test("unreadable is neutral and dashed, never red or missing", async () => {
    const w = await board();
    const m = mark(w, "repo-india", "Runner");
    expect(m.attributes("data-state")).toBe("unreadable");
    expect(m.classes()).toContain("tone-neutral");
    expect(m.classes()).toContain("unknown");
    expect(m.classes()).not.toContain("tone-bad");
    expect(m.attributes("title")).not.toMatch(/missing/i);
  });

  test("a cell the scan has no entry for is 'not in this scan', not a gap", async () => {
    const s = seed();
    delete s.rows[0]!.cells.runner;
    const w = await board(s);
    const m = mark(w, "repo-alpha", "Runner");
    expect(m.attributes("data-state")).toBe("not_in_scan");
    expect(m.classes()).toContain("tone-neutral");
  });

  test("only a present cell is ever drawn present, and only green", async () => {
    const w = await board();
    for (const m of w.findAll(".mark")) {
      const present = m.attributes("data-state") === "present";
      expect(m.classes().includes("tone-ok")).toBe(present);
      expect(m.text() === "✓").toBe(present);
    }
  });
});

describe("filters", () => {
  const rowsShown = (w: Awaited<ReturnType<typeof board>>) =>
    w.findAll("tbody tr").map((r) => r.attributes("data-repo"));
  const pill = (w: Awaited<ReturnType<typeof board>>, label: string) =>
    w.findAll(".pill").find((b) => b.text().startsWith(label))!;

  test("counts are computed client-side and never count unreadable or undefined as a gap", async () => {
    const w = await board();
    expect(pill(w, "All repos").text()).toBe("All repos · 13");
    // Gap = a missing or stale defined cell. repo-india (all unreadable) and repo-hotel (n/a)
    // are not gaps.
    expect(pill(w, "Has a gap").text()).toBe("Has a gap · 6");
    expect(pill(w, "Services only").text()).toBe("Services only · 10");
    expect(pill(w, "Unreadable").text()).toBe("Unreadable · 2");
  });

  test("Has a gap and Services only change the visible rows", async () => {
    const w = await board();
    expect(rowsShown(w)).toHaveLength(13);
    await pill(w, "Has a gap").trigger("click");
    expect(rowsShown(w)).toEqual([
      "repo-bravo",
      "repo-charlie",
      "repo-foxtrot",
      "repo-golf",
      "repo-kilo",
      "repo-mike",
    ]);
    expect(pill(w, "Has a gap").attributes("aria-pressed")).toBe("true");
    await pill(w, "Services only").trigger("click");
    expect(rowsShown(w)).not.toContain("repo-echo");
    expect(rowsShown(w)).not.toContain("repo-hotel");
    expect(rowsShown(w)).not.toContain("repo-juliet");
    expect(rowsShown(w)).toHaveLength(10);
    await pill(w, "All repos").trigger("click");
    expect(rowsShown(w)).toHaveLength(13);
  });

  test("Unreadable finds the undetermined repos, and Has a gap does not include an unreadable-only one", async () => {
    const w = await board();
    await pill(w, "Unreadable").trigger("click");
    expect(rowsShown(w)).toEqual(["repo-foxtrot", "repo-india"]);
    await pill(w, "Has a gap").trigger("click");
    expect(rowsShown(w)).not.toContain("repo-india");
  });

  test("a row with unreadable cells carries a marker with words, and others do not", async () => {
    const w = await board();
    const marked = w.findAll("tbody tr").filter((r) => r.find(".unread").exists());
    expect(marked.map((r) => r.attributes("data-repo"))).toEqual(["repo-foxtrot", "repo-india"]);
    expect(marked[0]!.get(".unread").text()).toContain("unreadable");
  });

  test("with no board the pills are inert and look it", async () => {
    const w = await board(syntheticPractices("unavailable"));
    for (const b of w.findAll(".pill")) expect(b.attributes("disabled")).toBeDefined();
  });
});

describe("KPIs", () => {
  const tile = (w: Awaited<ReturnType<typeof board>>, label: string) =>
    w.get(`section[aria-label='${label}']`);

  test("fully covered says what was left out and what is undetermined", async () => {
    const w = await board(withUndefinedColumn(seed()));
    const t = tile(w, "Fully covered").text();
    expect(t).toContain("of 13 repos");
    expect(t).toContain("1 undetermined");
    expect(t).toContain(`${UNDEFINED} left out`);
  });

  test("biggest gap is the computed count and says what is unreadable in that column", async () => {
    const s = seed();
    const w = await board(s);
    const t = tile(w, "Biggest gap").text();
    expect(t).toContain(String(s.kpis.biggestGap.kind === "gap" ? s.kpis.biggestGap.repos : -1));
    expect(t).toMatch(/is missing; \d+ more unreadable there, not counted/);
  });

  test("with nothing missing, 'None' is words and the unreadable cells are mentioned", async () => {
    const s = seed();
    s.kpis.biggestGap = { kind: "none" };
    const t = tile(await board(s), "Biggest gap").text();
    expect(t).toContain("None");
    expect(t).toContain("unreadable cells could hide one");
  });

  test("stale cells and the unreadable count are separate", async () => {
    const t = tile(await board(), "Stale cells").text();
    expect(t).toContain("present but stale or misconfigured");
    expect(t).toMatch(/\d+ unreadable, not counted here/);
  });

  test("trend: a value is signed points with its two days", async () => {
    const t = tile(await board(), "Coverage trend").text();
    expect(t).toContain("+6.3");
    expect(t).toContain("pts / 30 d");
    expect(t).toContain("2026-10-10");
  });

  test("trend short_history says how many days exist, with no number as the trend", async () => {
    const t = tile(await board(seed("short_history")), "Coverage trend").text();
    expect(t).toContain("9 of 30 days of history");
    expect(t).toContain("No trend yet");
    expect(t).not.toContain("pts");
  });

  test("trend no_baseline_in_window says the history has a hole, not 'wait'", async () => {
    const t = tile(await board(seed("no_baseline")), "Coverage trend").text();
    expect(t).toContain("history has a hole where the 30-day baseline should be");
    expect(t).not.toContain("of 30 days");
    expect(t).not.toContain("pts");
  });
});

describe("selection and the detail panel", () => {
  const panel = (w: Awaited<ReturnType<typeof board>>) => w.get("section[aria-label='Gap detail']");

  test("nothing selected prompts for a selection", async () => {
    expect((await panel(await board())).text()).toContain("Select a repo");
  });

  test("a click selects a row and lists each non-present cell with evidence and the fix path", async () => {
    const w = await board(withUndefinedColumn(seed()));
    await w.get("tr[data-repo='repo-charlie']").trigger("click");
    const p = panel(w);
    expect(p.text()).toContain("repo-charlie");
    const items = p.findAll("article");
    // charlie: PR, Plan doctrine, Runner, Wiki missing (an undefined column would not be listed).
    expect(items.map((i) => i.attributes("data-state"))).toEqual([
      "missing",
      "missing",
      "missing",
      "missing",
    ]);
    expect(items[0]!.text()).toContain("PR");
    expect(items[0]!.text()).toContain("no file at the expected path");
    expect(items[0]!.text()).toContain("Add a pr-review.yml caller");
    expect(items[0]!.get("code").text()).toBe(".github/workflows/pr-review.yml");
    expect(p.text()).not.toContain(UNDEFINED);
    expect(w.get("tr[data-repo='repo-charlie']").classes()).toContain("selected");
  });

  test("the repo button selects from the keyboard (Enter on a button is a click)", async () => {
    const w = await board();
    const b = w.get("tr[data-repo='repo-bravo'] button.pick");
    expect(b.attributes("aria-pressed")).toBe("false");
    await b.trigger("click");
    expect(b.attributes("aria-pressed")).toBe("true");
    expect(panel(w).text()).toContain("repo-bravo");
  });

  test("an unreadable cell is listed as unknown, with no fix and not called a gap", async () => {
    const w = await board();
    await w.get("tr[data-repo='repo-india']").trigger("click");
    const p = panel(w);
    const items = p.findAll("article");
    expect(items.length).toBe(6);
    expect(items.every((i) => i.attributes("data-state") === "unreadable")).toBe(true);
    expect(p.find("code").exists()).toBe(false);
    expect(p.text()).toContain("0 known gaps");
    expect(p.text()).toContain("6 not known");
  });

  test("a selection the filter hides is dropped, not described", async () => {
    const w = await board();
    await w.get("tr[data-repo='repo-alpha']").trigger("click");
    expect(panel(w).text()).toContain("repo-alpha");
    await w
      .findAll(".pill")
      .find((b) => b.text().startsWith("Has a gap"))!
      .trigger("click");
    expect(panel(w).text()).toContain("Select a repo");
  });

  test("the fix path can be copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const w = await board();
    await w.get("tr[data-repo='repo-charlie']").trigger("click");
    await panel(w).get("article button").trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(".github/workflows/pr-review.yml");
    expect(panel(w).get("article button").text()).toBe("Copied");
  });
});

describe("scan metadata and banners", () => {
  test("says when it scanned, the status and the unreadable repo count", async () => {
    const w = await board();
    expect(w.get(".scan").text()).toMatch(
      /Scanned .* · scan partial · 2 of 13 repos have unreadable cells/,
    );
    expect(w.find(".stale-note").exists()).toBe(false);
  });

  test("a stale scan keeps its data and says it is stale", async () => {
    const w = await board(seed("stale"));
    expect(w.get(".stale-note").text()).toContain("This scan is stale");
    expect(w.find("table").exists()).toBe(true);
  });

  test("a scan dated in the future is not read as fresh", async () => {
    const w = await board(seed("future"));
    const note = w.get(".stale-note").text();
    expect(note).toContain("dated in the future");
    expect(note).not.toContain("is stale");
  });

  test("a failed newest attempt is said while the older scan is shown", async () => {
    const s = seed();
    s.scan.latestRun = "error";
    expect((await board(s)).get(".scan").text()).toContain("newest scan attempt ended in an error");
  });
});

describe("whole-board states", () => {
  test.each([
    ["no_scan_yet", "No practices scan has finished yet."],
    ["scanner_unavailable", "The practices scanner is unavailable"],
    ["scanner_error", "latest run ended in an error"],
  ] as const)("unavailable %s is said in words with no matrix", async (reason, words) => {
    const w = await board({ kind: "unavailable", generatedAt: "2026-11-10T00:00:00Z", reason });
    expect(w.get("[data-reason]").text()).toContain(words);
    expect(w.find("table").exists()).toBe(false);
    expect(w.find(".kpis").exists()).toBe(false);
  });

  test("not_wired names the ticket and draws nothing", async () => {
    const w = await board(syntheticPractices("not_wired"));
    expect(w.text()).toContain("Not wired yet");
    expect(w.text()).toContain("SATL-35");
    expect(w.find("table").exists()).toBe(false);
  });

  test("a payload missing a nested field is the unreadable state", async () => {
    const bad = seed();
    delete (bad.rows[0]!.cells.pr as { state?: unknown }).state;
    const w = await board(bad);
    expect(w.find("table").exists()).toBe(false);
    expect(w.text()).toContain("cannot read");
  });

  test("an unknown cell state is invalid, not drawn", async () => {
    const bad = seed();
    (bad.rows[0]!.cells.pr as { state: string }).state = "fine";
    expect((await board(bad)).find("table").exists()).toBe(false);
  });

  test("a server error with no data is words", async () => {
    fetchMock.mockResolvedValue(json(503, { error: "practices unavailable" }));
    const w = mount(PracticesBoard);
    mounted.push(w);
    await flushPromises();
    expect(w.get("[role='alert']").text()).toContain("The Satlink server reported an error.");
  });

  test("a 401 shows the Connect form and a token is then sent as a bearer", async () => {
    fetchMock.mockResolvedValueOnce(json(401, { error: "unauthorized" }));
    const w = mount(PracticesBoard);
    mounted.push(w);
    await flushPromises();
    expect(w.find("input[type='password']").exists()).toBe(true);
    fetchMock.mockImplementation(() => Promise.resolve(json(200, seed())));
    await w.get("input").setValue("tok-9");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(fetchMock.mock.calls.at(-1)?.[1].headers.Authorization).toBe("Bearer tok-9");
    expect(getToken()).toBe("tok-9");
    expect(w.find("table").exists()).toBe(true);
  });

  test("polls every 5 minutes and keeps the last good data when a refresh fails", async () => {
    const w = await board();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(w.find("table").exists()).toBe(true);
    expect(w.get(".stale-note").text()).toContain("may be out of date");
  });

  test("calls GET /api/practices with no parameters", async () => {
    await board();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/practices");
  });
});

// A measurement may be 0; the absence of one never is.
describe("an all-unavailable board", () => {
  function bareNumbers(el: Element): string[] {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const bare: string[] = [];
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const t = (n.textContent ?? "").trim();
      if (/^[-+]?\d+([.,]\d+)?%?$/.test(t)) bare.push(t);
    }
    return bare;
  }

  test("an unavailable scan has no bare number and no state mark", async () => {
    const w = await board(syntheticPractices("unavailable"));
    expect(bareNumbers(w.element)).toEqual([]);
    expect(w.findAll(".mark, .tone-ok, .tone-bad")).toHaveLength(0);
    expect(w.text()).not.toMatch(/\b0\b/);
  });

  test("a scan where every cell is unreadable draws no present, missing or gap", async () => {
    const s = seed();
    for (const r of s.rows)
      for (const c of s.columns)
        r.cells[c.id]!.state = c.state === "defined" ? "unreadable" : c.state;
    s.columns = s.columns.map((c) => ({
      ...c,
      missingCells: 0,
      unreadableCells: c.state === "defined" ? s.rows.length : 0,
    }));
    s.kpis = {
      ...s.kpis,
      fullyCovered: { ...s.kpis.fullyCovered, count: 0, undetermined: s.rows.length },
      biggestGap: { kind: "none" },
      staleCells: 0,
    };
    const w = await board(s);
    expect(
      w.findAll("tbody .mark[data-state='present'], tbody .mark[data-state='missing']"),
    ).toHaveLength(0);
    expect(w.findAll("tbody .tone-ok, tbody .tone-bad, tbody .tone-warn")).toHaveLength(0);
    expect(w.get("section[aria-label='Biggest gap']").text()).toContain(
      "nothing is known to be missing",
    );
    expect(w.get("section[aria-label='Fully covered']").text()).toContain("13 undetermined");
    // Has a gap counts nothing: unreadable is not a gap.
    expect(
      w
        .findAll(".pill")
        .find((b) => b.text().startsWith("Has a gap"))!
        .text(),
    ).toBe("Has a gap · 0");
  });
});

describe("review fixes", () => {
  const panel = (w: Awaited<ReturnType<typeof board>>) => w.get("section[aria-label='Gap detail']");
  const select = async (w: Awaited<ReturnType<typeof board>>, repo: string) =>
    w.get(`tr[data-repo='${repo}'] button.pick`).trigger("click");

  test("a repo with unreadable cells does not read as fully counted", async () => {
    const w = await board();
    await select(w, "repo-foxtrot");
    // foxtrot: PR stale, Portfolio unreadable, five present: 5 of 7, 1 not known.
    expect(panel(w).get(".count").text()).toBe("5 of 7 present, 1 not known");
    expect(panel(w).text()).not.toContain("applicable practices present");
  });

  test("a fully unreadable row says nothing could be read, not 0 of 0", async () => {
    const w = await board();
    await select(w, "repo-india");
    // india: PR present, the other six unreadable.
    expect(panel(w).get(".count").text()).toBe("1 of 7 present, 6 not known");
    const s = seed();
    for (const c of s.columns)
      s.rows[0]!.cells[c.id]!.state = c.state === "defined" ? "unreadable" : c.state;
    const w2 = await board(s);
    await select(w2, "repo-alpha");
    expect(panel(w2).get(".count").text()).toBe("Nothing could be read for this repo");
    expect(panel(w2).text()).not.toMatch(/0 of 0/);
  });

  test("a stored missing cell in a not_defined column is never a gap", async () => {
    const s = withUndefinedColumn(seed());
    s.rows[0]!.cells.pilot!.state = "missing";
    const w = await board(s);
    expect(mark(w, "repo-alpha", UNDEFINED).attributes("data-state")).toBe("not_defined");
    expect(
      w
        .findAll(".pill")
        .find((b) => b.text().startsWith("Has a gap"))!
        .text(),
    ).toBe("Has a gap · 6");
    await select(w, "repo-alpha");
    expect(panel(w).findAll("article")).toHaveLength(0);
  });

  test("a stored scan with a cell for a column the registry no longer has still draws (Dispatch cut, SATL-33)", async () => {
    const s = seed();
    for (const r of s.rows) {
      r.cells.dispatch = {
        state: "not_defined",
        evidence: "Dispatch is undecided",
        observedAt: "x",
      };
    }
    const w = await board(s);
    expect(w.findAll("thead th").map((h) => h.text())).not.toContain("Dispatch");
    expect(w.findAll(".mark[aria-label*=', Dispatch:']")).toHaveLength(0);
    expect(mark(w, "repo-alpha", "PR").attributes("data-state")).toBe("present");
  });

  test("a denied clipboard says Copy failed", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("no")) },
    });
    const w = await board();
    await select(w, "repo-charlie");
    await panel(w).get("article button").trigger("click");
    await flushPromises();
    expect(panel(w).get("article button").text()).toBe("Copy failed");
  });

  test("markup in a repo name, evidence and a fix path is text, never elements", async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    const s = seed();
    s.rows[0]!.repo = evil;
    s.rows[0]!.cells.pr!.state = "missing";
    s.rows[0]!.cells.pr!.evidence = evil;
    s.columns[0]!.fix = { path: evil, wording: evil };
    const w = await board(s);
    await w.get("tr button.pick").trigger("click");
    expect(w.find("img").exists()).toBe(false);
    expect(panel(w).text()).toContain(evil);
    expect(w.find("tbody th button").text()).toContain(evil);
  });

  test("polling pauses while the tab is hidden", async () => {
    await board();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
  });

  test("selecting a repo is announced in a polite live region", async () => {
    const w = await board();
    const live = panel(w).get("[role='status']");
    expect(live.text()).toBe("");
    await select(w, "repo-charlie");
    expect(live.text()).toBe("Selected repo-charlie: 3 of 7 applicable practices present");
  });

  test("the legend names every state a cell can show", async () => {
    const w = await board();
    const states = w.findAll(".legend .mark").map((m) => m.attributes("data-state"));
    expect(states).toEqual([
      "present",
      "stale",
      "missing",
      "not_applicable",
      "unreadable",
      "not_defined",
      "not_implemented",
      "not_in_scan",
    ]);
  });
});
