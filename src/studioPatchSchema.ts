import { z } from "zod/v4";
import { patchOp as baseOperation } from "./ui/protocol.ts";
import { studioNavigationPatchOpSchema } from "./ui/navigation.ts";

const operation = z.union([baseOperation, studioNavigationPatchOpSchema]);

export const patchIntent = z.strictObject({
  action: z.literal("patch"),
  ops: z.array(operation).min(1).max(8),
});
export type PatchIntent = z.infer<typeof patchIntent>;
