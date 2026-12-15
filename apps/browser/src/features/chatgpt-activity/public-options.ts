import { activityOptions, siteAccess } from "./adapters/settings";

export { ChatgptActivitySettings } from "./ui/settings";
export async function activitySiteRequirements() {
  return (await activityOptions.read()).enabled ? [siteAccess.origins] : [];
}
