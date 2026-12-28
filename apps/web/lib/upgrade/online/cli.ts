import "server-only";
import { readFile } from "node:fs/promises";
import { ONLINE_UPGRADE_RELEASE } from "../compatibility";
import { OnlineUpgradeBlocked, summarizeOnlineState, toOnlineBlocker } from "./coordinator";
import { type DeploymentTemplate, KubernetesUpgrade, onlineConfigSchema } from "./kubernetes";
import { readOnlineStatus, runOnlineCommand } from "./runtime";

export const runKubernetesOnlineCli = async (args: string[], assetRoot: URL) => {
  try {
    const [command, ...extra] = args;
    if (!["prepare", "finalize", "status"].includes(command) || extra.length)
      throw new OnlineUpgradeBlocked("invalid_online_command");
    if (command === "status") return await readOnlineStatus();
    const raw: unknown = JSON.parse(await readFile("/etc/formbricks-online/config.json", "utf8"));
    const config = onlineConfigSchema.parse(raw);
    const sources = JSON.parse(await readFile(new URL("source-images.json", assetRoot), "utf8")) as Record<
      string,
      string[]
    >;
    config.sourceDigests = sources[config.sourceVersion];
    if (!config.sourceDigests?.length) throw new OnlineUpgradeBlocked("unsupported_source_release");

    // The hook runs in the target image, whose release build stamps package.json beside the CLI directory.
    const targetPackage = JSON.parse(await readFile(new URL("../package.json", assetRoot), "utf8")) as {
      version?: unknown;
    } | null;
    const version = targetPackage?.version;
    const targetRelease =
      typeof version === "string"
        ? /^(\d+\.\d+)\.(?:0|[1-9]\d*)(?:-[a-z\d-]+(?:\.[a-z\d-]+)*)?$/i.exec(version)?.[1]
        : undefined;
    if (targetRelease !== ONLINE_UPGRADE_RELEASE)
      throw new OnlineUpgradeBlocked("unsupported_target_release");

    const platform = await KubernetesUpgrade.connect(config);
    return await runOnlineCommand(
      command as "prepare" | "finalize" | "status",
      {
        targetImage: config.targetImage,
        sourceVersion: config.sourceVersion,
        sessionAffinity: config.sessionAffinity,
        preflight: (retirementStarted) => platform.preflight(retirementStarted),
        verifySourceConsumersAbsent: () => platform.verifySourceConsumersAbsent(),
        jobDrainTimeoutSeconds: config.jobDrainTimeoutSeconds,
        retireSourceConsumers: async (assertLock) => {
          platform.assertLock = assertLock;
          await platform.retireSourceConsumers();
        },
        verifyConsumers: () => platform.waitForConsumers(),
        handoff: async (assertLock) => {
          platform.assertLock = assertLock;
          const template = JSON.parse(
            await readFile("/etc/formbricks-online/deployment.json", "utf8")
          ) as DeploymentTemplate;
          await platform.handoff(template);
        },
        releaseAccess: async (assertLock) => {
          platform.assertLock = assertLock;
          await platform.releaseAccess();
        },
        cleanup: async (assertLock) => {
          platform.assertLock = assertLock;
          await platform.cleanup();
        },
      },
      assetRoot
    );
  } catch (error) {
    const result = summarizeOnlineState(null, toOnlineBlocker(error, "invalid_online_configuration"));
    result.rollbackTo60Allowed = false;
    return result;
  }
};
