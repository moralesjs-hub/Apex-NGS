import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fileNameFrom, writeDossierKey } from "../api";
import { PdfExport } from "./PdfExport";

let answer: (r: Response) => void;
const fetchMock = vi.fn((_url: string) => new Promise<Response>((resolve) => { answer = resolve; }));
const pdf = (disposition: string) => new Response("%PDF", { headers: { "Content-Disposition": disposition } });
let saved: { name: string; href: string }[];
const create = vi.fn(() => "blob:report");
const revoke = vi.fn();

beforeEach(() => {
  saved = [];
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  // jsdom has neither object URLs nor downloads.
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.href });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let client: QueryClient;
const open = (from = new QueryClient()) => {
  client = from;
  render(<QueryClientProvider client={client}><PdfExport playerId="a b" season={2025} /></QueryClientProvider>);
};
const button = () => screen.getByRole("button");

it("downloads once under the server's file name, says it is busy, and frees the memory", async () => {
  const timers = vi.spyOn(globalThis, "setTimeout");
  open();
  await userEvent.click(screen.getByRole("button", { name: "Export PDF report" }));
  expect(button().textContent).toBe("Preparing PDF");
  expect(screen.getByRole("status").textContent).toContain("Preparing the PDF");
  // It keeps the keyboard focus while busy, and a second press does nothing.
  expect(document.activeElement).toBe(button());
  await userEvent.click(button());
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/scout/export-pdf/a%20b?season=2025"]);

  await act(async () => answer(pdf("attachment; filename=Scouting_Dossier_Ja'Marr_Chase_2025.pdf")));
  await waitFor(() => expect(saved).toEqual([{ name: "Scouting_Dossier_Ja'Marr_Chase_2025.pdf", href: "blob:report" }]));
  expect(button().textContent).toBe("Export PDF report");
  // iOS asks the visitor first and reads the file after that, so it has to stay for a while.
  const [free, after] = timers.mock.calls.find(([, ms]) => ms === 40_000)!;
  expect(after).toBe(40_000);
  expect(revoke).not.toHaveBeenCalled();
  (free as () => void)();
  expect(revoke).toHaveBeenCalledWith("blob:report");
});

it("shows the server's sentence when it refuses, and can be tried again", async () => {
  open();
  await userEvent.click(button());
  await act(async () => answer(Response.json({ detail: "Today's reports are used up." }, { status: 429 })));
  expect((await screen.findByRole("alert")).textContent).toBe("The PDF was not made. Today's reports are used up.");
  expect(saved).toEqual([]);
  await userEvent.click(button());
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => answer(pdf("attachment")));
  await waitFor(() => expect(saved[0]?.name).toBe("scouting-report.pdf"));
});

it("reads every form of file name", () => {
  expect(fileNameFrom('attachment; filename="A B; C.pdf"')).toBe("A B; C.pdf");
  expect(fileNameFrom("attachment; filename=plain.pdf; filename*=UTF-8''Jos%C3%A9.pdf")).toBe("José.pdf");
  expect(fileNameFrom("attachment; filename*=UTF-8''%ZZ.pdf")).toBeNull();
  expect(fileNameFrom(null)).toBeNull();
});

it("is still busy after leaving and coming back, and asks only once", async () => {
  open();
  await userEvent.click(button());
  cleanup();
  open(client);
  expect(button().textContent).toBe("Preparing PDF");
  await userEvent.click(button());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => answer(pdf("attachment; filename=a.pdf")));
  await waitFor(() => expect(button().textContent).toBe("Export PDF report"));
  expect(saved).toHaveLength(1);
});

it("waits while the same report is being written", async () => {
  open();
  let finish!: () => void;
  const writing = client.getMutationCache().build(client, {
    mutationKey: writeDossierKey("receiver", "a b", 2025),
    mutationFn: () => new Promise<void>((resolve) => { finish = resolve; }),
  });
  await act(async () => { void writing.execute(undefined); });
  await waitFor(() => expect(button().textContent).toBe("Writing the report"));
  await userEvent.click(button());
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(button().textContent).toBe("Export PDF report"));
});

it("has the page read the saved report again, because an export can write one", async () => {
  open();
  const keys = [["dossier", "a b", 2025], ["status"], ["search", "burner", 2025], ["dossier", "other", 2025]];
  keys.forEach((key) => client.setQueryData(key, "old"));
  await userEvent.click(button());
  await act(async () => answer(pdf("attachment")));
  await waitFor(() => expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true, false]));
});
