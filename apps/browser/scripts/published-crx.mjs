import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";

// Digests verified against the public packages at the repository cutover.
// Neither a local filename nor the presence of a signature proves publication.
const cutoverId = "heohbljjdnlklnheaohejlgkakcbfdhe";
const cutover = {
  "0.12.49": "d6f6cf477f7cf4f8edab698cbc377cce82e4e0b59b4b4ec62bb0aee077e81207",
  "0.12.50": "53408be399f472adfb58d9c53045cb0ef7d4b769226b75d1e3375dcf4f6d0792",
  "0.13.0": "238bdb4b9503f25e36c26f03b0aa97d355523223891406961fd9bfbd5799dc1a",
};

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function filename(version) {
  if (
    typeof version !== "string" ||
    !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version) ||
    version.split(".").some((part) => Number(part) > 65535)
  )
    throw Error("Invalid package version.");
  return `browser-mods-${version}.crx`;
}

export async function retainPublished({
  directory,
  archive,
  extension,
  config: { origin, id },
  previous,
  fetchAsset,
}) {
  const path = join(directory, "published-crx.json");
  let records = {};
  try {
    const receipt = JSON.parse(await fs.readFile(path, "utf8"));
    if (
      receipt.id !== id ||
      receipt.origin !== origin ||
      !receipt.records ||
      Array.isArray(receipt.records) ||
      typeof receipt.records !== "object"
    )
      throw Error(
        "Invalid published CRX record or different release identity.",
      );
    records = receipt.records;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (id === cutoverId && previous) {
      if (previous !== "0.13.0")
        throw Error(
          "Restore published-crx.json from the signing machine before publishing.",
        );
      records = { ...cutover };
    }
  }
  const save = async () => {
    const temp = path + "." + randomUUID();
    await fs.writeFile(
      temp,
      JSON.stringify({ id, origin, records }, null, 2) + "\n",
      {
        mode: 0o600,
        flag: "wx",
      },
    );
    await fs.rename(temp, path);
  };
  if (previous) {
    const name = filename(previous);
    const response = await fetchAsset(`${origin}/browser-mods/${name}`);
    if (!response.ok) throw Error("The published CRX is unavailable.");
    const bytes = Buffer.from(await response.arrayBuffer());
    const hash = digest(bytes);
    if (records[previous] && records[previous] !== hash)
      throw Error("The live CRX differs from the verified release.");
    records[previous] = hash;
    await fs.writeFile(join(extension, name), bytes, { flag: "wx" });
  } else if (Object.keys(records).length) {
    throw Error("The published update feed is missing.");
  }
  for (const [version, hash] of Object.entries(records)) {
    if (version === previous) continue;
    const name = filename(version);
    const bytes = await fs.readFile(join(archive, name));
    if (digest(bytes) !== hash)
      throw Error(`Restore the verified ${name} before publishing.`);
    await fs.writeFile(join(extension, name), bytes, { flag: "wx" });
  }
  // Save only already published versions before deployment. The caller
  // records the new one after comparing the live bytes to the signed CRX.
  await save();
  return async (version, bytes) => {
    filename(version);
    records[version] = digest(bytes);
    await save();
  };
}
