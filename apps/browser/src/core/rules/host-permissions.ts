function matchPattern(value: string) {
  const parts = /^([^:]+):\/\/([^/]*)\//.exec(value);
  const scheme = parts?.[1];
  const host = parts?.[2];
  if (!scheme || host === undefined) return;
  return { host, schemes: scheme === "*" ? ["http", "https"] : [scheme] };
}

function coversHost(grant: string, required: string) {
  if (grant === "*" || grant === required) return true;
  const suffix = grant.startsWith("*.") ? grant.slice(2) : "";
  return !!suffix && (required === suffix || required.endsWith("." + suffix));
}

export function hostPermissionsOverlap(left: string, right: string) {
  if (left === right || left === "<all_urls>" || right === "<all_urls>")
    return true;
  const first = matchPattern(left);
  const second = matchPattern(right);
  return (
    !!first &&
    !!second &&
    first.schemes.some((scheme) => second.schemes.includes(scheme)) &&
    (coversHost(first.host, second.host) || coversHost(second.host, first.host))
  );
}

export function hostPermissionCovered(
  grants: readonly string[],
  required: string,
) {
  if (grants.includes(required) || grants.includes("<all_urls>")) return true;
  const need = matchPattern(required);
  if (!need) return false;
  const available = grants.map(matchPattern);
  return need.schemes.every((scheme) =>
    available.some(
      (grant) =>
        grant?.schemes.includes(scheme) && coversHost(grant.host, need.host),
    ),
  );
}
