import type { RoutineMessage } from "../../../contracts/routines";
import type { SavedGroupSummary } from "../../../contracts/worker-messages";
import type { Values } from "@doview/mods-shared/actions/typescript";

export async function requestRoutine(
  action: RoutineMessage["action"],
  id = "none",
  inputs: Values = {},
) {
  const response = await chrome.runtime.sendMessage<
    RoutineMessage,
    {
      ok: boolean;
      groups?: SavedGroupSummary[];
      active?: string;
      code?: string;
    }
  >({
    target: "background",
    type: "routine",
    action,
    id,
    inputs,
  });
  if (!response.ok)
    throw Error("Check Routines in Options for setup and recent runs.");
  return response;
}
