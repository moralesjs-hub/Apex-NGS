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

it("never shows visitors a raw error, but passes on what the API wrote for them", async () => {
  const failure = async (body: string, status: number) => {
    vi.stubGlobal("fetch", async () => new Response(body, { status }));
    const error = await request("/probe").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  };
  const broken = "This site had a problem. Try again in a minute.";
  expect((await failure("Internal Server Error", 500)).message).toBe(broken);
  expect(await failure("<html>", 200)).toMatchObject({ message: broken, status: 502 });
  expect((await failure(JSON.stringify({ detail: [{ msg: "Input should be a valid integer" }] }), 422)).message).toBe("This site couldn't answer that request.");
  expect(await failure(JSON.stringify({ detail: "Keep the search to 200 characters or fewer." }), 422)).toMatchObject({ message: "Keep the search to 200 characters or fewer.", status: 422 });
  expect((await failure(JSON.stringify({ detail: "The AI is busy." }), 503)).message).toBe("The AI is busy.");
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
