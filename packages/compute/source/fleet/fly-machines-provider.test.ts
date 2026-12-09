import { describe, expect, it } from "vitest";
import { createFlyMachinesProvider } from "./fly-machines-provider";
import { fleetNeedsIdleSweep, type FleetStatus } from "./types";

type Call = { method: string; path: string; body?: unknown };

type FakeMachine = {
  id: string;
  state: string;
  config?: Record<string, unknown>;
  updated_at?: string;
};

type FakeFlyOptions = {
  /** Return a response to short-circuit a call; undefined falls through to the fake. */
  respond?: (call: Call) => Response | undefined;
  /** Machines created during a call are absent from the next list. */
  hideCreatedFromNextList?: boolean;
  /** State a stop call leaves the machine in. Mutate between calls to simulate settling. */
  stoppedState?: "stopped" | "stopping";
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function fakeFly(initial: FakeMachine[], options: FakeFlyOptions = {}) {
  let machines = [...initial];
  const calls: Call[] = [];
  let createCount = 0;
  let hiddenIds = new Set<string>();

  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const call: Call = {
      method: init?.method ?? "GET",
      path: parsed.pathname + parsed.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);

    const override = options.respond?.(call);
    if (override) return override;

    const { method, path } = call;
    if (method === "GET") {
      const visible = machines.filter((machine) => !hiddenIds.has(machine.id));
      hiddenIds = new Set();
      return json(visible);
    }
    if (method === "POST" && path.endsWith("/machines")) {
      createCount += 1;
      const id = `new-${createCount}`;
      const config = (call.body as { config: Record<string, unknown> }).config;
      machines = [...machines, { id, state: "started", config }];
      if (options.hideCreatedFromNextList) hiddenIds.add(id);
      return json({ id });
    }
    if (method === "POST" && path.endsWith("/start")) {
      const id = path.split("/").at(-2)!;
      machines = machines.map((machine) =>
        machine.id === id ? { ...machine, state: "started" } : machine
      );
      return json({});
    }
    if (method === "POST" && path.endsWith("/stop")) {
      const id = path.split("/").at(-2)!;
      const state = options.stoppedState ?? "stopped";
      machines = machines.map((machine) =>
        machine.id === id ? { ...machine, state } : machine
      );
      return json({});
    }
    if (method === "DELETE") {
      const id = path.split("/").at(-1)!.split("?")[0]!;
      machines = machines.filter((machine) => machine.id !== id);
      return new Response(null, { status: 204 });
    }
    return json({});
  }) as unknown as typeof fetch;

  /** Simulate Fly finishing transitions (`stopping` → `stopped`) between wakes. */
  const settle = () => {
    machines = machines.map((machine) =>
      machine.state === "stopping" ? { ...machine, state: "stopped" } : machine
    );
  };

  return { calls, fetchImpl, getMachines: () => machines, options, settle };
}

const seedConfig = {
  image: "x",
  metadata: { fly_platform_version: "v2", fly_process_group: "app" },
  restart: { policy: "never" },
};

function createProvider(
  fetchImpl: typeof fetch,
  overrides: { maxMachineCount?: number } = {}
) {
  return createFlyMachinesProvider({
    appName: "app",
    apiToken: "t",
    fetchImpl,
    ...overrides,
  });
}

describe("createFlyMachinesProvider scale up", () => {
  it("starts stopped machines before creating new ones", async () => {
    const { calls, fetchImpl } = fakeFly([
      { id: "a", state: "started", config: { image: "x" } },
      { id: "b", state: "stopped", config: { image: "x" } },
    ]);
    const fleet = createProvider(fetchImpl);
    const result = await fleet.ensureReplicaCount(3);
    expect(result).toEqual({ replicaCount: 3, shortfall: 0 });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /v1/apps/app/machines",
      "POST /v1/apps/app/machines/b/start",
      "GET /v1/apps/app/machines",
      "POST /v1/apps/app/machines",
      "GET /v1/apps/app/machines",
      "GET /v1/apps/app/machines",
    ]);
    expect(
      calls.find((call) => call.method === "POST" && call.body)?.body
    ).toMatchObject({ config: { image: "x" } });
  });

  it("clones the seed with auto_destroy and without deploy ownership, mounts, or services", async () => {
    const { calls, fetchImpl } = fakeFly([
      {
        id: "seed",
        state: "stopped",
        config: {
          ...seedConfig,
          mounts: [{ volume: "vol_1", path: "/data" }],
          services: [{ internal_port: 8080 }],
        },
      },
    ]);
    const fleet = createProvider(fetchImpl);
    await fleet.ensureReplicaCount(2);

    const create = calls.find(
      (call) => call.method === "POST" && call.path === "/v1/apps/app/machines"
    );
    expect(create?.body).toEqual({
      region: "iad",
      config: {
        image: "x",
        auto_destroy: true,
        metadata: { fly_process_group: "app" },
        restart: { policy: "never" },
      },
    });
  });

  it("never edits the seed while scaling up", async () => {
    const { calls, fetchImpl } = fakeFly([
      { id: "seed", state: "stopped", config: seedConfig },
    ]);
    await createProvider(fetchImpl).ensureReplicaCount(2);
    expect(
      calls.some(
        (call) => call.method === "POST" && call.path.endsWith("/seed")
      )
    ).toBe(false);
  });

  it("reports a full shortfall when no machine exists to clone", async () => {
    const { fetchImpl } = fakeFly([]);
    expect(await createProvider(fetchImpl).ensureReplicaCount(2)).toEqual({
      replicaCount: 0,
      shortfall: 2,
    });
  });

  it("does not stop started machines when desired is positive", async () => {
    const { calls, fetchImpl } = fakeFly([
      { id: "a", state: "started" },
      { id: "b", state: "started" },
      { id: "c", state: "started" },
      { id: "d", state: "started" },
      { id: "e", state: "started" },
    ]);
    const result = await createProvider(fetchImpl).ensureReplicaCount(1);
    expect(result).toEqual({ replicaCount: 5, shortfall: 0 });
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.path.includes("/stop")
      )
    ).toHaveLength(0);
  });

  it("does not prune legacy stopped records when at the cap", async () => {
    const { calls, fetchImpl, getMachines } = fakeFly([
      { id: "a", state: "started", config: { image: "x" } },
      { id: "b", state: "stopped", config: { image: "x" } },
      { id: "c", state: "stopped", config: { image: "x" } },
      { id: "d", state: "stopped", config: { image: "x" } },
    ]);
    const result = await createProvider(fetchImpl, {
      maxMachineCount: 2,
    }).ensureReplicaCount(2);
    expect(result).toEqual({ replicaCount: 2, shortfall: 0 });
    expect(getMachines()).toHaveLength(4);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.path.endsWith("/machines")
      )
    ).toHaveLength(0);
  });

  it("re-lists before each create so concurrent wakes cannot overshoot", async () => {
    const { calls, fetchImpl } = fakeFly([
      { id: "a", state: "started", config: { image: "x" } },
    ]);
    await createProvider(fetchImpl, { maxMachineCount: 2 }).ensureReplicaCount(
      8
    );
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.path.endsWith("/machines")
      )
    ).toHaveLength(1);
  });

  it("counts a create that is not listed yet, so lag does not duplicate it", async () => {
    const { calls, fetchImpl } = fakeFly(
      [{ id: "seed", state: "stopped", config: seedConfig }],
      { hideCreatedFromNextList: true }
    );
    const result = await createProvider(fetchImpl, {
      maxMachineCount: 3,
    }).ensureReplicaCount(3);
    const starts = calls.filter(
      (call) => call.method === "POST" && call.path.endsWith("/start")
    );
    const creates = calls.filter(
      (call) => call.method === "POST" && call.path.endsWith("/machines")
    );
    expect(starts).toHaveLength(1);
    expect(creates).toHaveLength(2);
    expect(result.shortfall).toBe(1);
  });

  it("does not start a machine twice when a stale list still shows it stopped", async () => {
    const { calls, fetchImpl, options } = fakeFly([
      { id: "seed", state: "stopped", config: seedConfig },
    ]);
    options.respond = (call) =>
      call.method === "POST" && call.path.endsWith("/start")
        ? json({})
        : undefined;
    await createProvider(fetchImpl).ensureReplicaCount(1);
    expect(
      calls.filter((call) => call.path.endsWith("/seed/start"))
    ).toHaveLength(1);
  });
});

describe("createFlyMachinesProvider idle sweep", () => {
  it("keeps one seed and deletes surplus stopped records", async () => {
    const { calls, fetchImpl, getMachines } = fakeFly([
      { id: "seed-a", state: "stopped", config: seedConfig },
      { id: "extra-b", state: "stopped", config: { image: "x" } },
      {
        id: "clone-c",
        state: "stopped",
        config: { image: "x", auto_destroy: true },
      },
    ]);
    const result = await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(result).toEqual({ replicaCount: 0, shortfall: 0 });
    expect(getMachines().map((machine) => machine.id)).toEqual(["seed-a"]);
    const deletes = calls
      .filter((call) => call.method === "DELETE")
      .map((call) => call.path);
    expect(deletes).toEqual([
      "/v1/apps/app/machines/extra-b",
      "/v1/apps/app/machines/clone-c",
    ]);
    expect(deletes.every((path) => !path.includes("force"))).toBe(true);
  });

  it("never deletes the last seed", async () => {
    const { calls, fetchImpl, getMachines } = fakeFly([
      { id: "seed", state: "stopped", config: seedConfig },
    ]);
    await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(getMachines()).toHaveLength(1);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("keeps the Launch-managed seed regardless of list order", async () => {
    const { getMachines, fetchImpl } = fakeFly([
      { id: "a-extra", state: "stopped", config: { image: "x" } },
      { id: "z-seed", state: "stopped", config: seedConfig },
    ]);
    await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(getMachines().map((machine) => machine.id)).toEqual(["z-seed"]);
  });

  it("falls back to the lowest ID when no seed is Launch-managed", async () => {
    const { getMachines, fetchImpl } = fakeFly([
      { id: "b", state: "stopped", config: { image: "x" } },
      { id: "a", state: "stopped", config: { image: "x" } },
    ]);
    await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(getMachines().map((machine) => machine.id)).toEqual(["a"]);
  });

  it("stops started machines first and defers deletes until the seed settles", async () => {
    const { calls, fetchImpl, getMachines, settle } = fakeFly(
      [
        { id: "seed", state: "started", config: seedConfig },
        { id: "extra", state: "stopped", config: { image: "x" } },
      ],
      { stoppedState: "stopping" }
    );
    const provider = createProvider(fetchImpl);

    expect(await provider.ensureReplicaCount(0)).toEqual({
      replicaCount: 0,
      shortfall: 0,
    });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(getMachines()).toHaveLength(2);

    settle();
    await provider.ensureReplicaCount(0);
    expect(getMachines().map((machine) => machine.id)).toEqual(["seed"]);
  });

  it("treats a 404 on stop as already gone", async () => {
    const { fetchImpl } = fakeFly(
      [
        { id: "seed", state: "stopped", config: seedConfig },
        {
          id: "clone",
          state: "started",
          config: { image: "x", auto_destroy: true },
        },
      ],
      {
        respond: (call) =>
          call.method === "POST" && call.path.endsWith("/clone/stop")
            ? new Response("gone", { status: 404 })
            : undefined,
      }
    );
    await expect(
      createProvider(fetchImpl).ensureReplicaCount(0)
    ).resolves.toBeDefined();
  });

  it("treats a 404 on delete as already gone", async () => {
    const { calls, fetchImpl } = fakeFly(
      [
        { id: "seed", state: "stopped", config: seedConfig },
        { id: "extra", state: "stopped", config: { image: "x" } },
      ],
      {
        respond: (call) =>
          call.method === "DELETE"
            ? new Response("gone", { status: 404 })
            : undefined,
      }
    );
    const result = await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(result).toEqual({ replicaCount: 0, shortfall: 0 });
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("propagates non-404 delete failures such as a state conflict", async () => {
    const { fetchImpl } = fakeFly(
      [
        { id: "seed", state: "stopped", config: seedConfig },
        { id: "extra", state: "stopped", config: { image: "x" } },
      ],
      {
        respond: (call) =>
          call.method === "DELETE"
            ? new Response("machine is started", { status: 409 })
            : undefined,
      }
    );
    await expect(
      createProvider(fetchImpl).ensureReplicaCount(0)
    ).rejects.toThrow(/409/);
  });

  it("does not delete unclassified records or invent a seed", async () => {
    const { calls, getMachines, fetchImpl } = fakeFly([
      {
        id: "clone",
        state: "started",
        config: { image: "x", auto_destroy: true },
      },
      { id: "orphan", state: "stopped" },
    ]);
    await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(getMachines().map((machine) => machine.id)).toEqual([
      "clone",
      "orphan",
    ]);
    expect(getMachines().every((machine) => machine.state === "stopped")).toBe(
      true
    );
  });

  it("stops every started machine when desired is zero", async () => {
    const { calls, fetchImpl, getMachines } = fakeFly([
      { id: "a", state: "started" },
      { id: "b", state: "started" },
    ]);
    const result = await createProvider(fetchImpl).ensureReplicaCount(0);
    expect(result).toEqual({ replicaCount: 0, shortfall: 0 });
    expect(getMachines().every((machine) => machine.state === "stopped")).toBe(
      true
    );
    const stops = calls.filter(
      (call) => call.method === "POST" && call.path.includes("/stop")
    );
    expect(stops).toHaveLength(2);
    expect(stops[0]?.body).toEqual({ signal: "SIGTERM", timeout: "15s" });
  });
});

describe("createFlyMachinesProvider status", () => {
  it("is healthy with a seed and reports the record count", async () => {
    const { fetchImpl } = fakeFly([
      { id: "seed", state: "started", config: seedConfig },
      { id: "extra", state: "stopped", config: { image: "x" } },
    ]);
    const status = await createProvider(fetchImpl).status();
    expect(status).toMatchObject({
      healthy: true,
      actualReplicaCount: 1,
      machineCount: 2,
    });
  });

  it("is unhealthy with a deploy hint when no seed exists", async () => {
    const { fetchImpl } = fakeFly([
      {
        id: "clone",
        state: "stopped",
        config: { image: "x", auto_destroy: true },
      },
    ]);
    const status = await createProvider(fetchImpl).status();
    expect(status.healthy).toBe(false);
    expect(status.machineCount).toBe(1);
    expect(status.detail).toContain("fly deploy --ha=false");
  });

  it("reports unhealthy without a machine count when the API fails", async () => {
    const fleet = createFlyMachinesProvider({
      appName: "app",
      apiToken: "t",
      fetchImpl: (async () =>
        new Response("nope", { status: 401 })) as unknown as typeof fetch,
    });
    const status = await fleet.status();
    expect(status.healthy).toBe(false);
    expect(status.machineCount).toBeUndefined();
  });
});

describe("fleetNeedsIdleSweep", () => {
  const status = (overrides: Partial<FleetStatus>): FleetStatus => ({
    desiredReplicaCount: 0,
    actualReplicaCount: 0,
    healthy: true,
    ...overrides,
  });

  it("is true while any replica is started", () => {
    expect(fleetNeedsIdleSweep(status({ actualReplicaCount: 1 }))).toBe(true);
  });

  it("is true for stopped surplus records", () => {
    expect(fleetNeedsIdleSweep(status({ machineCount: 2 }))).toBe(true);
  });

  it("is false for a lone stopped seed", () => {
    expect(fleetNeedsIdleSweep(status({ machineCount: 1 }))).toBe(false);
  });

  it("is false when the API failed and counts are unknown", () => {
    expect(fleetNeedsIdleSweep(status({ healthy: false }))).toBe(false);
  });
});
