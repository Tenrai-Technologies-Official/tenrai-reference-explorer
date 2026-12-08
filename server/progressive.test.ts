import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { TenraiClient } from "@tenrai/sdk";
import express from "express";
import { explorerApi } from "./api.ts";
import type { LiveCuts } from "./live.ts";
import { shared } from "./shared.ts";

test("the overview, cut and validator summaries are available while secondary reads wait", { timeout: 5_000 }, async (context) => {
  const delayed = Promise.withResolvers<never[]>();
  const cut = { cut: { height: 7 } };
  const tx = { transaction_id: "a".repeat(96) };
  const detail = { validator: { validator_id: "b".repeat(96) } };
  const client = {
    node: { info: async () => ({}) },
    chain: { rates: () => delayed.promise, epoch: async () => ({}) },
    mempool: { info: async () => ({}) },
    economics: { supply: async () => ({}), emission: async () => ({ reduction_interval_cuts: 10 }) },
    cuts: {
      list: async () => ({ cuts: [cut] }),
      get: async () => cut,
      changes: async () => ({ changes: await delayed.promise }),
      transactions: async () => ({ transactions: [tx], next_cursor: null }),
    },
    blocks: { recent: async () => ({ blocks: [] }) },
    transactions: { recent: async () => ({ transactions: [tx] }) },
    privateTransfers: { cutItems: async () => null },
    staking: {
      validator: async () => detail,
      validatorPositions: async () => ({ positions: await delayed.promise }),
      validatorSlash: async () => ({ active_forfeiture: null }),
    },
  } as unknown as TenraiClient;
  const app = express().use(explorerApi(client, {} as LiveCuts));
  const server = app.listen(0, "127.0.0.1");
  context.after(() => {
    delayed.resolve([]);
    server.close();
  });
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const read = async <T>(path: string): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(2_000) });
    assert.equal(response.status, 200, path);
    return await response.json() as T;
  };
  const overview = read<{ transactions: (typeof tx)[] }>("/overview");
  const fullCut = read<{ cut: typeof cut }>("/cuts/7");
  const validatorPath = "/validators/" + detail.validator.validator_id;
  const fullValidator = read<{ detail: typeof detail }>(validatorPath);
  const [cutPage, blocks, transactions, summary, executed, validator] = await Promise.all([
    read<{ cuts: (typeof cut)[] }>("/cuts"),
    read<{ blocks: unknown[] }>("/blocks"),
    read<{ transactions: (typeof tx)[] }>("/transactions"),
    read<typeof cut>("/cuts/7/summary"),
    read<{ transactions: (typeof tx)[] }>("/cuts/7/transactions"),
    read<typeof detail>(validatorPath + "/detail"),
  ]);
  assert.deepEqual(cutPage.cuts, [cut]);
  assert.deepEqual(blocks.blocks, []);
  assert.deepEqual(transactions.transactions, [tx]);
  assert.deepEqual(summary, cut);
  assert.deepEqual(executed.transactions, [tx]);
  assert.deepEqual(validator, detail);
  delayed.resolve([]);
  assert.deepEqual((await overview).transactions, [tx]);
  assert.deepEqual((await fullCut).cut, cut);
  assert.deepEqual((await fullValidator).detail, detail);
});

test("concurrent refreshes reuse a slow upstream read", async () => {
  const response = Promise.withResolvers<number>();
  let calls = 0;
  const read = shared(0, () => {
    calls += 1;
    return response.promise;
  });
  const first = read();
  assert.equal(read(), first);
  assert.equal(calls, 1);
  response.resolve(7);
  assert.equal(await first, 7);
  await read();
  assert.equal(calls, 2);
});
