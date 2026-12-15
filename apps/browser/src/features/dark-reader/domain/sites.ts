// Only retail storefronts. AWS, Seller Central and arbitrary subdomains
// have different layouts and must keep the normal engine.
const storefront =
  /^(?:www\.|smile\.)?amazon\.(?:com|ca|com\.mx|com\.br|co\.uk|de|fr|it|es|nl|se|pl|com\.be|ie|co\.jp|in|com\.au|sg|ae|sa|eg|com\.tr|co\.za)$/;

export function siteStyle(host: string) {
  if (host === "mail.google.com") return "gmail";
  if (storefront.test(host)) return "amazon";
  return undefined;
}

export function darkScript(host: string) {
  return siteStyle(host) ? "site-dark.js" : "automatic-dark.js";
}
