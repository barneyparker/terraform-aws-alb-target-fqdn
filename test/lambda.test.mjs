// @ts-check

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import {
  DeregisterTargetsCommand,
  DescribeTagsCommand,
  DescribeTargetGroupsCommand,
  DescribeTargetHealthCommand,
  RegisterTargetsCommand,
} from "@aws-sdk/client-elastic-load-balancing-v2";

import { createHandler } from "../source/index.mjs";

/**
 * @typedef {import("@aws-sdk/client-elastic-load-balancing-v2").ElasticLoadBalancingV2Client} ElbClient
 */
/**
 * @typedef {import("@aws-sdk/client-elastic-load-balancing-v2").TargetGroup} TargetGroup
 */
/**
 * @typedef {import("@aws-sdk/client-elastic-load-balancing-v2").TargetDescription} TargetDescription
 */
/**
 * @typedef {import("@aws-sdk/client-elastic-load-balancing-v2").Tag} Tag
 */
/**
 * @typedef {"ipv4" | "ipv6"} IpAddressType
 */
/**
 * @typedef {
 *   | DescribeTargetGroupsCommand
 *   | DescribeTagsCommand
 *   | DescribeTargetHealthCommand
 *   | RegisterTargetsCommand
 *   | DeregisterTargetsCommand
 * } SupportedCommand
 */
/**
 * @typedef {
 *   | import("@aws-sdk/client-elastic-load-balancing-v2").DescribeTargetGroupsCommandOutput
 *   | import("@aws-sdk/client-elastic-load-balancing-v2").DescribeTagsCommandOutput
 *   | import("@aws-sdk/client-elastic-load-balancing-v2").DescribeTargetHealthCommandOutput
 *   | import("@aws-sdk/client-elastic-load-balancing-v2").RegisterTargetsCommandOutput
 *   | import("@aws-sdk/client-elastic-load-balancing-v2").DeregisterTargetsCommandOutput
 * } SupportedOutput
 */
/**
 * @typedef {{
 *   active: number;
 *   maxActive: number;
 * }} ClientStats
 */
/**
 * @typedef {{
 *   client: ElbClient;
 *   calls: SupportedCommand[];
 *   stats: ClientStats;
 * }} FakeClient
 */
/**
 * @typedef {{
 *   targetGroupPages?: readonly (readonly TargetGroup[])[];
 *   tags?: ReadonlyMap<string, readonly Tag[]>;
 *   health?: ReadonlyMap<string, readonly TargetDescription[]>;
 *   failTagsFor?: ReadonlySet<string>;
 *   failHealthFor?: ReadonlySet<string>;
 *   failRegisterFor?: ReadonlySet<string>;
 *   failDescribeTargetGroups?: string;
 *   delayMs?: number;
 * }} FakeConfig
 */
/**
 * @typedef {{
 *   fqdn: string;
 *   ipAddressType: IpAddressType;
 * }} ResolveCall
 */
/**
 * @typedef {(fqdn: string, ipAddressType: IpAddressType) => Promise<string[]>} Resolver
 */

const ARN_1 =
  "arn:aws:elasticloadbalancing:eu-west-1:123456789012:targetgroup/one/abc";
const ARN_2 =
  "arn:aws:elasticloadbalancing:eu-west-1:123456789012:targetgroup/two/def";
const ARN_3 =
  "arn:aws:elasticloadbalancing:eu-west-1:123456789012:targetgroup/three/ghi";
const ARN_4 =
  "arn:aws:elasticloadbalancing:eu-west-1:123456789012:targetgroup/four/jkl";

/** @type {import("aws-lambda").EventBridgeEvent<"Scheduled Event", Readonly<Record<string, never>>>} */
const SCHEDULED_EVENT = {
  id: "test-event",
  version: "0",
  account: "123456789012",
  time: "2026-01-01T00:00:00Z",
  region: "eu-west-1",
  resources: [],
  source: "aws.events",
  "detail-type": "Scheduled Event",
  detail: {},
};

/** @type {import("aws-lambda").Context} */
const TEST_CONTEXT = {
  callbackWaitsForEmptyEventLoop: false,
  functionName: "test-function",
  functionVersion: "1",
  invokedFunctionArn:
    "arn:aws:lambda:eu-west-1:123456789012:function:test-function",
  memoryLimitInMB: "256",
  awsRequestId: "test-request",
  logGroupName: "/aws/lambda/test-function",
  logStreamName: "test-stream",
  getRemainingTimeInMillis: () => 300000,
  done: () => {},
  fail: () => {},
  succeed: () => {},
};

/**
 * @param {string} arn
 * @param {{
 *   targetType?: import("@aws-sdk/client-elastic-load-balancing-v2").TargetTypeEnum;
 *   ipAddressType?: "ipv4" | "ipv6";
 * }} [options]
 * @returns {TargetGroup}
 */
function makeTargetGroup(arn, options = {}) {
  return {
    TargetGroupArn: arn,
    TargetType: options.targetType ?? "ip",
    IpAddressType: options.ipAddressType ?? "ipv4",
  };
}

/**
 * @param {string} value
 * @returns {Tag}
 */
function fqdnTag(value) {
  return { Key: "FQDN", Value: value };
}

/**
 * @param {(command: SupportedCommand) => Promise<SupportedOutput>} handler
 * @param {number} [delayMs]
 * @returns {FakeClient}
 */
function makeFakeClient(handler, delayMs = 0) {
  /** @type {SupportedCommand[]} */
  const calls = [];
  /** @type {ClientStats} */
  const stats = { active: 0, maxActive: 0 };

  /** @type {{ send: (command: SupportedCommand) => Promise<SupportedOutput> }} */
  const fake = {
    async send(command) {
      calls.push(command);
      stats.active += 1;
      stats.maxActive = Math.max(stats.maxActive, stats.active);
      try {
        if (delayMs > 0) {
          await sleep(delayMs);
        }
        return await handler(command);
      } finally {
        stats.active -= 1;
      }
    },
  };

  return {
    client: /** @type {ElbClient} */ (/** @type {unknown} */ (fake)),
    calls,
    stats,
  };
}

/**
 * @param {FakeConfig} [config]
 * @returns {FakeClient}
 */
function makeConfiguredClient(config = {}) {
  /** @type {readonly (readonly TargetGroup[])[]} */
  const pages = config.targetGroupPages ?? [[]];
  /** @type {ReadonlyMap<string, readonly Tag[]>} */
  const tags = config.tags ?? new Map();
  /** @type {ReadonlyMap<string, readonly TargetDescription[]>} */
  const health = config.health ?? new Map();
  /** @type {ReadonlySet<string>} */
  const failTagsFor = config.failTagsFor ?? new Set();
  /** @type {ReadonlySet<string>} */
  const failHealthFor = config.failHealthFor ?? new Set();
  /** @type {ReadonlySet<string>} */
  const failRegisterFor = config.failRegisterFor ?? new Set();
  let pageIndex = 0;

  return makeFakeClient(async (command) => {
    if (command instanceof DescribeTargetGroupsCommand) {
      if (config.failDescribeTargetGroups) {
        throw new Error(config.failDescribeTargetGroups);
      }
      const targetGroups = pages[Math.min(pageIndex, pages.length - 1)];
      pageIndex += 1;
      return {
        TargetGroups: [...targetGroups],
        NextMarker:
          pageIndex < pages.length ? `page-${pageIndex}` : undefined,
      };
    }

    if (command instanceof DescribeTagsCommand) {
      const arns = command.input.ResourceArns ?? [];
      if (arns.some((arn) => failTagsFor.has(arn))) {
        throw new Error("DescribeTags throttled");
      }
      return {
        TagDescriptions: arns.map((arn) => ({
          ResourceArn: arn,
          Tags: [...(tags.get(arn) ?? [])],
        })),
      };
    }

    if (command instanceof DescribeTargetHealthCommand) {
      const arn = command.input.TargetGroupArn;
      if (arn && failHealthFor.has(arn)) {
        throw new Error(`DescribeTargetHealth failed for ${arn}`);
      }
      return {
        TargetHealthDescriptions: (arn ? (health.get(arn) ?? []) : []).map(
          (Target) => ({ Target }),
        ),
      };
    }

    if (command instanceof RegisterTargetsCommand) {
      const arn = command.input.TargetGroupArn;
      if (arn && failRegisterFor.has(arn)) {
        throw new Error(`RegisterTargets failed for ${arn}`);
      }
      return {};
    }

    return {};
  }, config.delayMs ?? 0);
}

/**
 * @param {ReadonlyMap<string, readonly string[]>} addressesByFqdn
 * @param {number} [delayMs]
 * @returns {{ resolve: Resolver; calls: ResolveCall[] }}
 */
function makeResolver(addressesByFqdn, delayMs = 0) {
  /** @type {ResolveCall[]} */
  const calls = [];

  /** @type {Resolver} */
  const resolve = async (fqdn, ipAddressType) => {
    calls.push({ fqdn, ipAddressType });
    if (delayMs > 0) {
      await sleep(delayMs);
    }
    const addresses = addressesByFqdn.get(fqdn);
    if (!addresses) {
      throw new Error(`No fake addresses configured for ${fqdn}`);
    }
    return [...addresses];
  };

  return { resolve, calls };
}

/**
 * @param {readonly SupportedCommand[]} calls
 * @param {new (input: never) => SupportedCommand} Command
 * @returns {number}
 */
function countCalls(calls, Command) {
  return calls.filter((command) => command instanceof Command).length;
}

/**
 * @param {Promise<unknown>} promise
 * @param {readonly RegExp[]} patterns
 * @returns {Promise<void>}
 */
async function expectRejection(promise, patterns) {
  /** @type {unknown} */
  let rejection = undefined;
  try {
    await promise;
  } catch (error) {
    rejection = error;
  }
  assert.ok(rejection instanceof Error, "expected promise to reject");
  for (const pattern of patterns) {
    assert.match(rejection.message, pattern);
  }
}


test("pages through target groups and only processes ip target groups", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [
      [
        makeTargetGroup(ARN_1),
        makeTargetGroup(ARN_2, { targetType: "instance" }),
      ],
      [makeTargetGroup(ARN_3, { ipAddressType: "ipv6" })],
    ],
    tags: new Map([
      [ARN_1, [fqdnTag("one.example.com")]],
      [ARN_2, [fqdnTag("ignored.example.com")]],
      [ARN_3, [fqdnTag("six.example.com")]],
    ]),
  });
  const resolver = makeResolver(
    new Map([
      ["one.example.com", ["10.0.0.1"]],
      ["six.example.com", ["2001:db8::1"]],
    ]),
  );

  const result = await createHandler(fake.client, {
    resolveAddresses: resolver.resolve,
    availabilityZone: "all",
    fqdnTag: "FQDN",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  assert.deepEqual(result, {
    message: "done",
    targetGroupsChecked: 2,
    targetGroupsUpdated: 2,
  });
  assert.deepEqual(
    resolver.calls.sort((a, b) => a.fqdn.localeCompare(b.fqdn)),
    [
      { fqdn: "one.example.com", ipAddressType: "ipv4" },
      { fqdn: "six.example.com", ipAddressType: "ipv6" },
    ],
  );

  const tagCalls = fake.calls.filter(
    (command) => command instanceof DescribeTagsCommand,
  );
  assert.equal(tagCalls.length, 1);
  const tagCall = tagCalls[0];
  assert.ok(tagCall instanceof DescribeTagsCommand);
  assert.deepEqual(tagCall.input.ResourceArns, [ARN_1, ARN_3]);

  const groupCalls = fake.calls.filter(
    (command) => command instanceof DescribeTargetGroupsCommand,
  );
  assert.equal(groupCalls.length, 2);
  const secondGroupCall = groupCalls[1];
  assert.ok(secondGroupCall instanceof DescribeTargetGroupsCommand);
  assert.deepEqual(secondGroupCall.input, { Marker: "page-1" });
});

test("fetches tags in batches of 20 with bounded concurrency", async () => {
  const targetGroups = Array.from({ length: 45 }, (_, index) =>
    makeTargetGroup(`arn:${index}`),
  );
  const tags = new Map(
    targetGroups.map((group) => [
      group.TargetGroupArn ?? "",
      [fqdnTag("example.com")],
    ]),
  );
  const fake = makeConfiguredClient({
    targetGroupPages: [targetGroups],
    tags,
    delayMs: 5,
  });
  const resolver = makeResolver(new Map([["example.com", ["10.0.0.1"]]]));

  const result = await createHandler(fake.client, {
    maxConcurrency: 2,
    resolveAddresses: resolver.resolve,
    availabilityZone: "all",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  assert.equal(result.targetGroupsChecked, 45);
  assert.equal(result.targetGroupsUpdated, 45);

  const tagCalls = fake.calls.filter(
    (command) => command instanceof DescribeTagsCommand,
  );
  assert.deepEqual(
    tagCalls.map((command) => {
      assert.ok(command instanceof DescribeTagsCommand);
      return command.input.ResourceArns?.length;
    }),
    [20, 20, 5],
  );
  assert.equal(fake.stats.maxActive, 2);
});

test("trims FQDN values, ignores empty/non-matching tags, and supports custom tag keys", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [
      [
        makeTargetGroup(ARN_1),
        makeTargetGroup(ARN_2),
        makeTargetGroup(ARN_3),
        makeTargetGroup(ARN_4),
      ],
    ],
    tags: new Map([
      [ARN_1, [fqdnTag("  one.example.com  ")]],
      [ARN_2, [fqdnTag("   ")]],
      [ARN_3, [{ Key: "OTHER", Value: "three.example.com" }]],
      [ARN_4, [{ Key: "DNS_NAME", Value: "four.example.com" }]],
    ]),
  });
  const resolver = makeResolver(
    new Map([
      ["one.example.com", ["10.0.0.1"]],
      ["four.example.com", ["10.0.0.4"]],
    ]),
  );

  const result = await createHandler(fake.client, {
    resolveAddresses: resolver.resolve,
    availabilityZone: "all",
    fqdnTag: "DNS_NAME",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  assert.deepEqual(result, {
    message: "done",
    targetGroupsChecked: 1,
    targetGroupsUpdated: 1,
  });
  assert.deepEqual(resolver.calls, [
    { fqdn: "four.example.com", ipAddressType: "ipv4" },
  ]);
});

test("registers missing targets before deregistering stale targets with their metadata", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [[makeTargetGroup(ARN_1)]],
    tags: new Map([[ARN_1, [fqdnTag("one.example.com")]]]),
    health: new Map([
      [
        ARN_1,
        [
          {
            Id: "10.0.0.1",
            Port: 8080,
            AvailabilityZone: "eu-west-1a",
            QuicServerId: "0x0123456789abcdef",
          },
          { Id: "10.0.0.2", Port: 80 },
        ],
      ],
    ]),
  });
  const resolver = makeResolver(
    new Map([
      ["one.example.com", ["10.0.0.3", "10.0.0.2", "10.0.0.3"]],
    ]),
  );

  const result = await createHandler(fake.client, {
    resolveAddresses: resolver.resolve,
    availabilityZone: "eu-west-1a",
    fqdnTag: "FQDN",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  assert.deepEqual(result, {
    message: "done",
    targetGroupsChecked: 1,
    targetGroupsUpdated: 1,
  });

  const registerIndex = fake.calls.findIndex(
    (command) => command instanceof RegisterTargetsCommand,
  );
  const deregisterIndex = fake.calls.findIndex(
    (command) => command instanceof DeregisterTargetsCommand,
  );
  assert.ok(registerIndex >= 0);
  assert.ok(deregisterIndex > registerIndex);

  const registerCall = fake.calls[registerIndex];
  assert.ok(registerCall instanceof RegisterTargetsCommand);
  assert.deepEqual(registerCall.input, {
    TargetGroupArn: ARN_1,
    Targets: [{ Id: "10.0.0.3", AvailabilityZone: "eu-west-1a" }],
  });

  const deregisterCall = fake.calls[deregisterIndex];
  assert.ok(deregisterCall instanceof DeregisterTargetsCommand);
  assert.deepEqual(deregisterCall.input, {
    TargetGroupArn: ARN_1,
    Targets: [
      {
        Id: "10.0.0.1",
        Port: 8080,
        AvailabilityZone: "eu-west-1a",
        QuicServerId: "0x0123456789abcdef",
      },
    ],
  });
});

test("is idempotent when registered targets already match DNS", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [[makeTargetGroup(ARN_1)]],
    tags: new Map([[ARN_1, [fqdnTag("one.example.com")]]]),
    health: new Map([[ARN_1, [{ Id: "10.0.0.1" }]]]),
  });
  const resolver = makeResolver(
    new Map([["one.example.com", ["10.0.0.1"]]]),
  );

  const result = await createHandler(fake.client, {
    resolveAddresses: resolver.resolve,
    availabilityZone: "all",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  assert.deepEqual(result, {
    message: "done",
    targetGroupsChecked: 1,
    targetGroupsUpdated: 0,
  });
  assert.equal(
    countCalls(fake.calls, RegisterTargetsCommand),
    0,
  );
  assert.equal(
    countCalls(fake.calls, DeregisterTargetsCommand),
    0,
  );
});

test("omits AvailabilityZone from registrations when configured empty", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [[makeTargetGroup(ARN_1)]],
    tags: new Map([[ARN_1, [fqdnTag("one.example.com")]]]),
  });
  const resolver = makeResolver(
    new Map([["one.example.com", ["10.0.0.1"]]]),
  );

  await createHandler(fake.client, {
    resolveAddresses: resolver.resolve,
    availabilityZone: "",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  const registerCall = fake.calls.find(
    (command) => command instanceof RegisterTargetsCommand,
  );
  assert.ok(registerCall instanceof RegisterTargetsCommand);
  assert.deepEqual(registerCall.input, {
    TargetGroupArn: ARN_1,
    Targets: [{ Id: "10.0.0.1" }],
  });
});

test("processes target groups in parallel up to the concurrency limit", async () => {
  const targetGroups = [ARN_1, ARN_2, ARN_3, ARN_4].map((arn) =>
    makeTargetGroup(arn),
  );
  const tags = new Map(
    targetGroups.map((group, index) => [
      group.TargetGroupArn ?? "",
      [fqdnTag(`host-${index}.example.com`)],
    ]),
  );
  const fake = makeConfiguredClient({
    targetGroupPages: [targetGroups],
    tags,
    delayMs: 10,
  });
  const resolver = makeResolver(
    new Map([
      ["host-0.example.com", ["10.0.0.1"]],
      ["host-1.example.com", ["10.0.0.2"]],
      ["host-2.example.com", ["10.0.0.3"]],
      ["host-3.example.com", ["10.0.0.4"]],
    ]),
    10,
  );

  const result = await createHandler(fake.client, {
    maxConcurrency: 2,
    resolveAddresses: resolver.resolve,
    availabilityZone: "all",
  })(SCHEDULED_EVENT, TEST_CONTEXT);

  assert.equal(result.targetGroupsChecked, 4);
  assert.equal(result.targetGroupsUpdated, 4);
  assert.equal(fake.stats.maxActive, 2);
});

test("resolves DNS concurrently with reading target health within a target group", async () => {
  /** @type {() => void} */
  let markHealthStarted = () => {};
  /** @type {Promise<void>} */
  const healthStarted = new Promise((resolve) => {
    markHealthStarted = () => {
      resolve();
    };
  });

  const fake = makeFakeClient(async (command) => {
    if (command instanceof DescribeTargetGroupsCommand) {
      return { TargetGroups: [makeTargetGroup(ARN_1)] };
    }
    if (command instanceof DescribeTagsCommand) {
      return {
        TagDescriptions: [
          { ResourceArn: ARN_1, Tags: [fqdnTag("one.example.com")] },
        ],
      };
    }
    if (command instanceof DescribeTargetHealthCommand) {
      markHealthStarted();
      return { TargetHealthDescriptions: [] };
    }
    return {};
  });

  /** @type {Resolver} */
  const resolve = async () => {
    await healthStarted;
    return ["10.0.0.1"];
  };

  const result = await Promise.race([
    createHandler(fake.client, {
      resolveAddresses: resolve,
      availabilityZone: "all",
    })(SCHEDULED_EVENT, TEST_CONTEXT),
    sleep(200).then(() => {
      throw new Error(
        "DNS resolution and target health lookup did not run concurrently",
      );
    }),
  ]);

  assert.equal(result.targetGroupsUpdated, 1);
  assert.equal(countCalls(fake.calls, RegisterTargetsCommand), 1);
});

test("isolates failures, keeps stale targets when registration fails, and reports all failures", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [[makeTargetGroup(ARN_1), makeTargetGroup(ARN_2), makeTargetGroup(ARN_3)]],
    tags: new Map([
      [ARN_1, [fqdnTag("missing.example.com")]],
      [ARN_2, [fqdnTag("ok.example.com")]],
      [ARN_3, [fqdnTag("register-fails.example.com")]],
    ]),
    health: new Map([[ARN_3, [{ Id: "10.0.0.99" }]]]),
    failRegisterFor: new Set([ARN_3]),
  });
  const resolver = makeResolver(
    new Map([
      ["ok.example.com", ["10.0.0.2"]],
      ["register-fails.example.com", ["10.0.0.3"]],
    ]),
  );

  await expectRejection(
    createHandler(fake.client, {
      resolveAddresses: resolver.resolve,
      availabilityZone: "all",
    })(SCHEDULED_EVENT, TEST_CONTEXT),
    [
      /Failed to update 2 target group\(s\)/,
      new RegExp(ARN_1),
      /No fake addresses configured/,
      new RegExp(ARN_3),
      /RegisterTargets failed/,
    ],
  );

  assert.equal(
    countCalls(fake.calls, RegisterTargetsCommand),
    2,
  );
  const registerCalls = fake.calls.filter(
    (command) => command instanceof RegisterTargetsCommand,
  );
  const successfulRegistration = registerCalls.find((command) => {
    assert.ok(command instanceof RegisterTargetsCommand);
    return command.input.TargetGroupArn === ARN_2;
  });
  assert.ok(successfulRegistration instanceof RegisterTargetsCommand);
  assert.deepEqual(successfulRegistration.input, {
    TargetGroupArn: ARN_2,
    Targets: [{ Id: "10.0.0.2", AvailabilityZone: "all" }],
  });

  const deregisterCalls = fake.calls.filter(
    (command) => command instanceof DeregisterTargetsCommand,
  );
  assert.equal(deregisterCalls.length, 0);
});

test("treats an empty resolver result as an error and makes no changes", async () => {
  const fake = makeConfiguredClient({
    targetGroupPages: [[makeTargetGroup(ARN_1)]],
    tags: new Map([[ARN_1, [fqdnTag("empty.example.com")]]]),
    health: new Map([[ARN_1, [{ Id: "10.0.0.1" }]]]),
  });
  const resolver = makeResolver(new Map([["empty.example.com", []]]));

  await assert.rejects(
    createHandler(fake.client, {
      resolveAddresses: resolver.resolve,
      availabilityZone: "all",
    })(SCHEDULED_EVENT, TEST_CONTEXT),
    /No ipv4 addresses resolved for empty\.example\.com/,
  );
  assert.equal(countCalls(fake.calls, RegisterTargetsCommand), 0);
  assert.equal(countCalls(fake.calls, DeregisterTargetsCommand), 0);
});

test("reports a failed tag batch without blocking other batches", async () => {
  const targetGroups = Array.from({ length: 25 }, (_, index) =>
    makeTargetGroup(`arn:${index}`),
  );
  const failingArn = targetGroups[0].TargetGroupArn ?? "";
  const tags = new Map(
    targetGroups.map((group) => [
      group.TargetGroupArn ?? "",
      [fqdnTag("example.com")],
    ]),
  );
  const fake = makeConfiguredClient({
    targetGroupPages: [targetGroups],
    tags,
    failTagsFor: new Set([failingArn]),
  });
  const resolver = makeResolver(new Map([["example.com", ["10.0.0.1"]]]));

  await expectRejection(
    createHandler(fake.client, {
      maxConcurrency: 2,
      resolveAddresses: resolver.resolve,
      availabilityZone: "all",
    })(SCHEDULED_EVENT, TEST_CONTEXT),
    [/DescribeTags throttled/, new RegExp(failingArn)],
  );

  const tagCalls = fake.calls.filter(
    (command) => command instanceof DescribeTagsCommand,
  );
  assert.deepEqual(
    tagCalls.map((command) => {
      assert.ok(command instanceof DescribeTagsCommand);
      return command.input.ResourceArns?.length;
    }),
    [20, 5],
  );
  assert.equal(countCalls(fake.calls, RegisterTargetsCommand), 5);
});

test("surfaces DescribeTargetGroups failures", async () => {
  const fake = makeConfiguredClient({
    failDescribeTargetGroups: "access denied",
  });
  const resolver = makeResolver(new Map());

  await assert.rejects(
    createHandler(fake.client, {
      resolveAddresses: resolver.resolve,
    })(SCHEDULED_EVENT, TEST_CONTEXT),
    /access denied/,
  );
  assert.equal(countCalls(fake.calls, DescribeTagsCommand), 0);
});
