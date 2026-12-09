import type {
  EnsureReplicaCountResult,
  FleetMachineRef,
  FleetProvider,
  FleetStatus,
  StopMachineOptions,
} from "./types";

export type FlyMachinesProviderOptions = {
  /** Fly app name. */
  appName: string;
  /** API token (org or app-scoped). Prefer env — do not hardcode. */
  apiToken: string;
  /** Machines API host. */
  apiBaseUrl?: string;
  /** Target region for newly created machines (e.g. `iad`). */
  region?: string;
  /**
   * Hard cap on machine records in the app. Creates never push past this.
   * Defaults to the desired count for each ensure call.
   */
  maxMachineCount?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
};

type FlyMachineConfig = Record<string, unknown>;

type FlyMachineSummary = {
  id: string;
  state: string;
  region?: string;
  updated_at?: string;
  config?: FlyMachineConfig;
};

class FlyMachinesApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function isRunning(machine: FlyMachineSummary): boolean {
  // `stopping` is in-flight SIGTERM — do not count toward desired or stale-start.
  return machine.state === "started" || machine.state === "starting";
}

function isStopped(machine: FlyMachineSummary): boolean {
  return machine.state === "stopped" || machine.state === "suspended";
}

function parseUpdatedAt(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Clone: created with `auto_destroy: true`; Fly deletes it when its process exits. */
function isClone(machine: FlyMachineSummary): boolean {
  return machine.config?.auto_destroy === true;
}

/** Seed: a bootable config that is not an auto-destroy clone. */
function isSeedCandidate(machine: FlyMachineSummary): boolean {
  const image = machine.config?.image;
  return (
    typeof image === "string" &&
    image.trim() !== "" &&
    machine.config?.auto_destroy !== true
  );
}

/** Records created by `fly deploy` carry this metadata; clones must not. */
function isLaunchManaged(machine: FlyMachineSummary): boolean {
  const metadata = machine.config?.metadata as
    Record<string, unknown> | undefined;
  return metadata?.fly_platform_version === "v2";
}

function isClassified(machine: FlyMachineSummary): boolean {
  return isClone(machine) || isSeedCandidate(machine);
}

/**
 * The one Machine kept at idle and used as the clone template. Launch-managed
 * records rank first so `fly deploy` keeps updating the seed it owns; otherwise
 * the lowest ID wins. Independent of list order and state.
 */
function selectSeed(
  machines: FlyMachineSummary[]
): FlyMachineSummary | undefined {
  return machines
    .filter(isSeedCandidate)
    .sort(
      (a, b) =>
        Number(isLaunchManaged(b)) - Number(isLaunchManaged(a)) ||
        a.id.localeCompare(b.id)
    )[0];
}

/** Copy of the seed config for a clone: auto-destroy on, deploy ownership, mounts, and services off. */
function cloneConfig(seedConfig: FlyMachineConfig): FlyMachineConfig {
  const { mounts: _mounts, services: _services, ...rest } = seedConfig;
  const metadata = { ...(seedConfig.metadata as Record<string, string>) };
  delete metadata.fly_platform_version;
  return {
    ...rest,
    auto_destroy: true,
    metadata,
  };
}

/**
 * Fly Machines fleet adapter (dark until the host enables it).
 *
 * Idle shape: one seed Machine is kept stopped; every other stopped record is
 * deleted by `ensureReplicaCount(0)`. Bursts start stopped Machines first, then
 * create clones of the seed with `auto_destroy: true`. `ensureReplicaCount(0)`
 * also stops started Machines (zombie backstop). It never stops a started
 * Machine while `desired > 0`, so busy tail workers survive.
 *
 * The app must be dedicated to these workers. Zero Machines is a shortfall:
 * the adapter clones a config and never invents the first Machine.
 */
export function createFlyMachinesProvider(
  options: FlyMachinesProviderOptions
): FleetProvider {
  const apiBaseUrl = (options.apiBaseUrl ?? "https://api.machines.dev").replace(
    /\/$/,
    ""
  );
  const region = options.region ?? "iad";
  const doFetch = options.fetchImpl ?? fetch;
  const appPath = `/v1/apps/${encodeURIComponent(options.appName)}/machines`;

  async function request<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    const response = await doFetch(`${apiBaseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new FlyMachinesApiError(
        response.status,
        `Fly Machines API ${method} ${path} failed: ${response.status} ${text}`
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /** A 404 means the Machine is already gone, which is the outcome we wanted. */
  async function requestUnlessGone(
    method: string,
    path: string,
    body?: unknown
  ): Promise<void> {
    try {
      await request(method, path, body);
    } catch (error) {
      if (error instanceof FlyMachinesApiError && error.status === 404) return;
      throw error;
    }
  }

  const fetchMachineList = () => request<FlyMachineSummary[]>("GET", appPath);

  /**
   * Starts and creates count toward the target before Fly lists them as
   * running. Only Machines this call touched count; the rest is read from Fly.
   */
  function countScheduled(
    machines: FlyMachineSummary[],
    touchedIds: Set<string>
  ): number {
    const runningIds = new Set(
      machines.filter(isRunning).map((machine) => machine.id)
    );
    const pendingCount = [...touchedIds].filter(
      (id) => !runningIds.has(id)
    ).length;
    return runningIds.size + pendingCount;
  }

  async function scaleUp(desired: number, maxMachineCount: number) {
    const attemptBudget = Math.min(desired, maxMachineCount);
    const startedIds = new Set<string>();
    const createdIds = new Set<string>();
    let attempts = 0;

    while (attempts < attemptBudget) {
      const machines = await fetchMachineList();
      if (
        countScheduled(machines, new Set([...startedIds, ...createdIds])) >=
        desired
      ) {
        return;
      }

      const seed = selectSeed(machines);
      const startable =
        seed && isStopped(seed) && !startedIds.has(seed.id)
          ? seed
          : machines.find(
              (machine) =>
                isStopped(machine) &&
                isClassified(machine) &&
                !startedIds.has(machine.id)
            );
      if (startable) {
        await request(
          "POST",
          `${appPath}/${encodeURIComponent(startable.id)}/start`
        );
        startedIds.add(startable.id);
        attempts += 1;
        continue;
      }

      const unlistedCreates = [...createdIds].filter(
        (id) => !machines.some((machine) => machine.id === id)
      ).length;
      if (
        !seed?.config ||
        machines.length + unlistedCreates >= maxMachineCount
      ) {
        return;
      }
      const created = await request<{ id: string }>("POST", appPath, {
        config: cloneConfig(seed.config),
        region,
      });
      createdIds.add(created.id);
      attempts += 1;
    }
  }

  /**
   * Zombie backstop plus idle cleanup. Deletion needs a seed that is stopped
   * and still selected on every re-list, so a wake that races a start or stop
   * defers cleanup instead of guessing.
   */
  async function reapIdle(): Promise<FlyMachineSummary[]> {
    for (const machine of (await fetchMachineList()).filter(isRunning)) {
      await requestUnlessGone(
        "POST",
        `${appPath}/${encodeURIComponent(machine.id)}/stop`,
        { signal: "SIGTERM", timeout: "15s" }
      );
    }

    let machines = await fetchMachineList();
    const keeper = selectSeed(machines);
    if (!keeper || !isStopped(keeper)) return machines;

    const victimIds = machines
      .filter(
        (machine) =>
          machine.id !== keeper.id &&
          isStopped(machine) &&
          isClassified(machine)
      )
      .map((machine) => machine.id);

    for (const victimId of victimIds) {
      machines = await fetchMachineList();
      const currentKeeper = selectSeed(machines);
      if (
        !currentKeeper ||
        currentKeeper.id !== keeper.id ||
        !isStopped(currentKeeper)
      ) {
        break;
      }
      const victim = machines.find((machine) => machine.id === victimId);
      if (!victim || !isStopped(victim) || !isClassified(victim)) continue;
      await requestUnlessGone(
        "DELETE",
        `${appPath}/${encodeURIComponent(victimId)}`
      );
    }

    return fetchMachineList();
  }

  return {
    async ensureReplicaCount(
      desiredReplicaCount: number
    ): Promise<EnsureReplicaCountResult> {
      const desired = Math.max(0, Math.floor(desiredReplicaCount));

      if (desired === 0) {
        const machines = await reapIdle();
        return {
          replicaCount: machines.filter(isRunning).length,
          shortfall: 0,
        };
      }

      const maxMachineCount = Math.max(
        1,
        Math.floor(options.maxMachineCount ?? desired)
      );
      await scaleUp(desired, maxMachineCount);

      const machines = await fetchMachineList();
      const replicaCount = machines.filter(isRunning).length;
      return {
        replicaCount,
        shortfall: Math.max(0, desired - replicaCount),
      };
    },

    async status(): Promise<FleetStatus> {
      try {
        const machines = await fetchMachineList();
        const actualReplicaCount = machines.filter(isRunning).length;
        const hasSeed = selectSeed(machines) !== undefined;
        return {
          desiredReplicaCount: actualReplicaCount,
          actualReplicaCount,
          healthy: hasSeed,
          machineCount: machines.length,
          detail: hasSeed
            ? `${machines.length} machine(s) in app ${options.appName}`
            : `no seed machine in app ${options.appName}; run fly deploy --ha=false`,
        };
      } catch (error) {
        return {
          desiredReplicaCount: 0,
          actualReplicaCount: 0,
          healthy: false,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async listMachines(): Promise<FleetMachineRef[]> {
      const machines = await fetchMachineList();
      return machines.map((machine) => ({
        id: machine.id,
        state: machine.state,
        updatedAt: parseUpdatedAt(machine.updated_at),
      }));
    },

    async stopMachine(
      machineId: string,
      stopOptions: StopMachineOptions = {}
    ): Promise<void> {
      await request(
        "POST",
        `${appPath}/${encodeURIComponent(machineId)}/stop`,
        {
          signal: stopOptions.signal ?? "SIGTERM",
          timeout: stopOptions.timeout ?? "15s",
        }
      );
    },
  };
}
