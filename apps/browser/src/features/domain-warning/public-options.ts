import { allowedOrigins, readDomainWarningSettings } from "./adapters/storage";
export { DomainWarningSettings } from "./ui/settings";
export async function domainWarningSiteRequirements() {
  return (await readDomainWarningSettings()).enabled ? [allowedOrigins] : [];
}
