import { z } from "zod";

export const packages = [
  [
    "beautifulsoup4",
    "Beautiful Soup",
    "Find headings, tables and other content in HTML.",
  ],
  ["html5lib", "html5lib", "Parse HTML the way a browser would."],
  ["lxml", "lxml", "Query HTML and XML with XPath."],
  ["python-dateutil", "dateutil", "Recognize dates and compare time zones."],
  ["regex", "regex", "Match patterns in multilingual text."],
] as const;
export type Package = (typeof packages)[number][0];
export const installation = z.strictObject({
  version: z.string(),
  packages: z.array(z.enum(packages.map(([key]) => key))),
});
export const pythonResult = z.union([
  z.strictObject({ error: z.string().max(1800) }),
  z.strictObject({
    output: z.string().max(16000),
    truncated: z.boolean(),
    normalized: z.string().max(3000),
  }),
]);
