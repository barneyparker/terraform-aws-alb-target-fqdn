// @ts-check

import {
  DeregisterTargetsCommand,
  DescribeTagsCommand,
  DescribeTargetGroupsCommand,
  DescribeTargetHealthCommand,
  ElasticLoadBalancingV2Client,
  RegisterTargetsCommand,
} from "@aws-sdk/client-elastic-load-balancing-v2";
import { lookup } from "node:dns/promises";

/**
 * @typedef {import("@aws-sdk/client-elastic-load-balancing-v2").ElasticLoadBalancingV2Client} ElbClient
 */
/**
 * @typedef {import("@aws-sdk/client-elastic-load-balancing-v2").TargetDescription} TargetDescription
 */
/**
 * @typedef {import("aws-lambda").Context} LambdaContext
 */
/**
 * @typedef {import("aws-lambda").EventBridgeEvent<"Scheduled Event", Readonly<Record<string, never>>>} ScheduledEvent
 */
/**
 * @typedef {"ipv4" | "ipv6"} IpAddressType
 */
/**
 * @typedef {{
 *   arn: string;
 *   ipAddressType: IpAddressType;
 * }} TargetGroupInfo
 */
/**
 * @typedef {{
 *   targetGroup: TargetGroupInfo;
 *   fqdn: string;
 * }} FqdnTarget
 */
/**
 * @typedef {{
 *   arn: string;
 *   reason: string;
 * }} TargetGroupFailure
 */
/**
 * @typedef {{
 *   targets: FqdnTarget[];
 *   failures: TargetGroupFailure[];
 * }} FqdnLookupResult
 */
/**
 * @typedef {{
 *   message: "done";
 *   targetGroupsChecked: number;
 *   targetGroupsUpdated: number;
 * }} HandlerResult
 */
/**
 * @template T
 * @typedef {{
 *   ok: true;
 *   value: T;
 * } | {
 *   ok: false;
 *   error: Error;
 * }} SettledResult
 */
/**
 * @typedef {(fqdn: string, ipAddressType: IpAddressType) => Promise<string[]>} AddressResolver
 */
/**
 * @typedef {(event: ScheduledEvent, context: LambdaContext) => Promise<HandlerResult>} ScheduledHandler
 */
/**
 * @typedef {{
 *   maxConcurrency?: number;
 *   resolveAddresses?: AddressResolver;
 *   fqdnTag?: string;
 *   availabilityZone?: string;
 * }} HandlerOptions
 */

const TAG_BATCH_SIZE = 20;
const MAX_CONCURRENCY = 5;

/**
 * @param {unknown} error
 * @returns {Error}
 */
function normalizeError(error) {
  if (error instanceof Error) {
    return error;
  }
  if (typeof error === "string") {
    return new Error(error);
  }
  return new Error("Unknown error");
}

/**
 * @template T
 * @param {readonly T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
function chunk(items, size) {
  /** @type {T[][]} */
  const batches = [];
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size));
  }
  return batches;
}

/**
 * Run async work with bounded concurrency while settling every item so one
 * failure cannot abort or leave the other workers rejected.
 *
 * @template T
 * @template R
 * @param {readonly T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<SettledResult<R>[]>}
 */
async function runWithConcurrency(items, concurrency, worker) {
  /** @type {SettledResult<R>[]} */
  const results = new Array(items.length);
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  let nextIndex = 0;

  /** @returns {Promise<void>} */
  const runWorker = async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }

      const item = items[index];
      try {
        const value = await worker(item, index);
        results[index] = { ok: true, value };
      } catch (error) {
        results[index] = { ok: false, error: normalizeError(error) };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * @param {ElbClient} client
 * @returns {Promise<TargetGroupInfo[]>}
 */
async function listIpTargetGroups(client) {
  /** @type {TargetGroupInfo[]} */
  const targetGroups = [];
  /** @type {string | undefined} */
  let nextMarker;

  do {
    const response = await client.send(
      new DescribeTargetGroupsCommand(
        nextMarker ? { Marker: nextMarker } : {},
      ),
    );

    for (const targetGroup of response.TargetGroups ?? []) {
      if (targetGroup.TargetType !== "ip" || !targetGroup.TargetGroupArn) {
        continue;
      }
      targetGroups.push({
        arn: targetGroup.TargetGroupArn,
        ipAddressType:
          targetGroup.IpAddressType === "ipv6" ? "ipv6" : "ipv4",
      });
    }

    nextMarker = response.NextMarker;
  } while (nextMarker);

  return targetGroups;
}

/**
 * @param {ElbClient} client
 * @param {readonly TargetGroupInfo[]} targetGroups
 * @param {string} tagKey
 * @param {number} concurrency
 * @returns {Promise<FqdnLookupResult>}
 */
async function findFqdnTargets(client, targetGroups, tagKey, concurrency) {
  const targetGroupsByArn = new Map(
    targetGroups.map((targetGroup) => [targetGroup.arn, targetGroup]),
  );
  const batches = chunk(targetGroups, TAG_BATCH_SIZE);
  const outcomes = await runWithConcurrency(
    batches,
    concurrency,
    async (batch) =>
      client.send(
        new DescribeTagsCommand({
          ResourceArns: batch.map((targetGroup) => targetGroup.arn),
        }),
      ),
  );

  /** @type {FqdnTarget[]} */
  const targets = [];
  /** @type {TargetGroupFailure[]} */
  const failures = [];

  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const outcome = outcomes[index];

    if (!outcome.ok) {
      const reason = `DescribeTags failed: ${outcome.error.message}`;
      for (const targetGroup of batch) {
        failures.push({ arn: targetGroup.arn, reason });
      }
      continue;
    }

    for (const description of outcome.value.TagDescriptions ?? []) {
      if (!description.ResourceArn) {
        continue;
      }

      const targetGroup = targetGroupsByArn.get(description.ResourceArn);
      if (!targetGroup) {
        continue;
      }

      const fqdnTag = (description.Tags ?? []).find(
        (tag) => tag.Key === tagKey,
      );
      const fqdn = fqdnTag?.Value?.trim();
      if (fqdn) {
        targets.push({ targetGroup, fqdn });
      }
    }
  }

  return { targets, failures };
}

/**
 * @param {string} fqdn
 * @param {IpAddressType} ipAddressType
 * @returns {Promise<string[]>}
 */
async function resolveAddresses(fqdn, ipAddressType) {
  /** @type {4 | 6} */
  const family = ipAddressType === "ipv6" ? 6 : 4;
  const addresses = await lookup(fqdn, { family, all: true });
  return [...new Set(addresses.map((entry) => entry.address))].sort();
}

/**
 * @param {ElbClient} client
 * @param {string} targetGroupArn
 * @returns {Promise<TargetDescription[]>}
 */
async function getCurrentTargets(client, targetGroupArn) {
  const response = await client.send(
    new DescribeTargetHealthCommand({ TargetGroupArn: targetGroupArn }),
  );
  /** @type {TargetDescription[]} */
  const targets = [];

  for (const description of response.TargetHealthDescriptions ?? []) {
    const target = description.Target;
    if (target?.Id) {
      targets.push(target);
    }
  }

  return targets;
}

/**
 * @param {ElbClient} client
 * @param {FqdnTarget} entry
 * @param {string} availabilityZone
 * @param {AddressResolver} resolve
 * @returns {Promise<boolean>}
 */
async function processTargetGroup(
  client,
  entry,
  availabilityZone,
  resolve,
) {
  const { targetGroup, fqdn } = entry;
  const [addresses, currentTargets] = await Promise.all([
    resolve(fqdn, targetGroup.ipAddressType),
    getCurrentTargets(client, targetGroup.arn),
  ]);
  const resolvedAddresses = [...new Set(addresses)].sort();

  if (resolvedAddresses.length === 0) {
    throw new Error(
      `No ${targetGroup.ipAddressType} addresses resolved for ${fqdn}`,
    );
  }

  console.info(
    "Target group %s: %s resolved to %s",
    targetGroup.arn,
    fqdn,
    resolvedAddresses.join(", "),
  );

  const desired = new Set(resolvedAddresses);
  /** @type {Set<string>} */
  const currentIds = new Set();
  for (const target of currentTargets) {
    if (target.Id) {
      currentIds.add(target.Id);
    }
  }

  const toRegister = resolvedAddresses.filter(
    (address) => !currentIds.has(address),
  );
  const toDeregister = currentTargets.filter(
    (target) => target.Id !== undefined && !desired.has(target.Id),
  );

  let updated = false;

  if (toRegister.length > 0) {
    /** @type {TargetDescription[]} */
    const registerTargets = toRegister.map((address) => {
      if (availabilityZone) {
        return { Id: address, AvailabilityZone: availabilityZone };
      }
      return { Id: address };
    });

    console.info(
      "Registering %s with %s",
      toRegister.join(", "),
      targetGroup.arn,
    );
    await client.send(
      new RegisterTargetsCommand({
        TargetGroupArn: targetGroup.arn,
        Targets: registerTargets,
      }),
    );
    updated = true;
  }

  if (toDeregister.length > 0) {
    /** @type {TargetDescription[]} */
    const deregisterTargets = toDeregister.map((target) => {
      /** @type {TargetDescription} */
      const deregisterTarget = { Id: target.Id };
      if (target.Port !== undefined) {
        deregisterTarget.Port = target.Port;
      }
      if (target.AvailabilityZone !== undefined) {
        deregisterTarget.AvailabilityZone = target.AvailabilityZone;
      }
      if (target.QuicServerId !== undefined) {
        deregisterTarget.QuicServerId = target.QuicServerId;
      }
      return deregisterTarget;
    });

    console.info(
      "Deregistering %s from %s",
      toDeregister
        .map((target) => target.Id)
        .filter((id) => id !== undefined)
        .join(", "),
      targetGroup.arn,
    );
    await client.send(
      new DeregisterTargetsCommand({
        TargetGroupArn: targetGroup.arn,
        Targets: deregisterTargets,
      }),
    );
    updated = true;
  }

  return updated;
}

/**
 * @param {ElbClient} client
 * @param {HandlerOptions} [options]
 * @returns {ScheduledHandler}
 */
export function createHandler(client, options = {}) {
  const maxConcurrency = options.maxConcurrency ?? MAX_CONCURRENCY;
  const resolve = options.resolveAddresses ?? resolveAddresses;

  /** @type {ScheduledHandler} */
  const handler = async (_event, _context) => {
    const fqdnTag = options.fqdnTag ?? process.env.FQDN_TAG ?? "FQDN";
    const availabilityZone = (
      options.availabilityZone ??
      process.env.AVAILABILITY_ZONE ??
      "all"
    ).trim();

    const targetGroups = await listIpTargetGroups(client);
    console.info(
      "Checking %d IP target group(s) for tag %s",
      targetGroups.length,
      fqdnTag,
    );

    const lookupResult = await findFqdnTargets(
      client,
      targetGroups,
      fqdnTag,
      maxConcurrency,
    );
    const failures = lookupResult.failures;

    const outcomes = await runWithConcurrency(
      lookupResult.targets,
      maxConcurrency,
      (target) => processTargetGroup(client, target, availabilityZone, resolve),
    );
    let updatedCount = 0;

    for (let index = 0; index < outcomes.length; index += 1) {
      const outcome = outcomes[index];
      const target = lookupResult.targets[index];
      if (outcome.ok) {
        if (outcome.value) {
          updatedCount += 1;
        }
      } else {
        failures.push({
          arn: target.targetGroup.arn,
          reason: outcome.error.message,
        });
      }
    }

    if (failures.length > 0) {
      for (const failure of failures) {
        console.error(
          "Failed to update target group %s: %s",
          failure.arn,
          failure.reason,
        );
      }
      throw new Error(
        `Failed to update ${failures.length} target group(s): ${failures
          .map((failure) => `${failure.arn} (${failure.reason})`)
          .join("; ")}`,
      );
    }

    return {
      message: "done",
      targetGroupsChecked: lookupResult.targets.length,
      targetGroupsUpdated: updatedCount,
    };
  };

  return handler;
}

const client = new ElasticLoadBalancingV2Client({});
export const handler = createHandler(client);
