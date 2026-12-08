import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { Config } from "@/lib/common/config";
import { dropSavedErrorState } from "@/lib/common/setup";
import { getIsSetup } from "@/lib/common/status";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";
import { closeOpenShows } from "@/lib/survey/widget";
import { UpdateQueue } from "@/lib/user/update-queue";
import * as User from "@/lib/user/user";
import { type Result, okVoid } from "@/types/error";

/**
 * The iOS `cleanup` command, which only the mobile build answers (`src/mobile.ts`): logs out, clears
 * Embedded Data and closes the survey; the shell then sends `stop`. Not set up, it drops a saved error
 * state, so the next `setup` doesn't wait it out, and logs out a saved user: a `setup` made just before
 * `cleanup`, while SDK Core was still starting, is dropped by the shell, where 2.3 had already run it.
 *
 * With `waitForOperations` it logs out behind the queued commands and the pending user updates.
 * Without, it drops the queued commands and logs out at once, as the 2.3 SDK's `cancelAllOperations()` did.
 */
export const cleanup = async (args: Record<string, unknown>): Promise<Result<void, unknown>> => {
  const commandQueue = CommandQueue.getInstance();
  if (args.waitForOperations === true) {
    await UpdateQueue.getInstance().whenSettled();
    if (getIsSetup()) return commandQueue.add(User.logout, CommandType.GeneralAction, false);
  } else {
    commandQueue.dropQueued();
    if (getIsSetup()) return User.logout();
  }
  dropSavedErrorState();
  // Saved data too broken to log out is thrown away by the next setup anyway.
  if (Config.getInstance().peek()) User.logout();
  EmbeddedDataStore.getInstance().clearEmbeddedData();
  closeOpenShows();
  return okVoid();
};
