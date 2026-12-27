import { onlineManager, QueryClientProvider, useMutation, useQuery } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, request } from "./api";
import { createClient } from "./client";
import { Message } from "./ui/Message";

beforeEach(() => {
  onlineManager.setOnline(false);
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

function Probe() {
  const query = useQuery({ queryKey: ["probe"], queryFn: () => request<string>("/probe") });
  const write = useMutation({ mutationFn: () => request<string>("/write") });
  return (
    <>
      {query.isError ? <Message title={query.error.message} onRetry={() => void query.refetch()} /> : <p>{query.data ?? "Loading"}</p>}
      <button onClick={() => write.mutate()}>{write.isError ? "Write failed" : "Write"}</button>
    </>
  );
}

it("says that the API can't be reached while offline, instead of waiting forever, and recovers", async () => {
  const client = createClient();
  const { retry } = client.getDefaultOptions().queries!;
  expect((retry as (n: number, e: Error) => boolean)(0, new ApiError("", 0))).toBe(true);
  client.setDefaultOptions({ ...client.getDefaultOptions(), queries: { ...client.getDefaultOptions().queries, retryDelay: 1 } });
  render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  expect(await screen.findByText("This site can't be reached. Check your connection.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Write" }));
  expect(await screen.findByRole("button", { name: "Write failed" })).toBeTruthy();

  vi.stubGlobal("fetch", async () => Response.json("Answer"));
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Answer")).toBeTruthy();
});

it("loads what failed by itself once the connection is back", async () => {
  const client = createClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 1 } });
  render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  await screen.findByText("This site can't be reached. Check your connection.");
  vi.stubGlobal("fetch", async () => Response.json("Answer"));
  onlineManager.setOnline(true);
  expect(await screen.findByText("Answer")).toBeTruthy();
});
