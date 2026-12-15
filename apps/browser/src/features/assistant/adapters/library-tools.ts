import { z } from "zod";
import { fail, noArguments, succeed, type Tools } from "../domain/tools";
import { publicUrl } from "./scope";

const read = { group: "Browser library", access: "read" } as const;
const query = z.string().trim().max(160);
export function addLibraryTools(tools: Tools) {
  tools.add({
    ...read,
    name: "history_search",
    description:
      "Search visited web pages by text. Empty text finds recent pages. Use ISO timestamps with offsets or null for the last week through now. Limit defaults to 25. Results omit URL queries and fragments.",
    schema: z.strictObject({
      query,
      start: z.iso.datetime({ offset: true }).nullable(),
      end: z.iso.datetime({ offset: true }).nullable(),
      limit: z.number().int().min(1).max(50).nullable(),
    }),
    async run({ query, start, end, limit }) {
      const endTime = end ? Date.parse(end) : Date.now();
      const startTime = start ? Date.parse(start) : endTime - 7 * 86400000;
      if (startTime < 0 || startTime >= endTime)
        return fail("Choose an earlier start date.");
      const rows = await chrome.history.search({
        text: query,
        startTime,
        endTime,
        maxResults: limit ?? 25,
      });
      return succeed(
        rows.flatMap((row) => {
          const url = publicUrl(row.url);
          return url
            ? [
                {
                  title: row.title?.slice(0, 200),
                  url: url.slice(0, 1000),
                  lastVisit: row.lastVisitTime
                    ? new Date(row.lastVisitTime).toISOString()
                    : null,
                  visits: row.visitCount,
                },
              ]
            : [];
        }),
      );
    },
  });
  tools.add({
    ...read,
    name: "browser_recently_closed",
    description:
      "List up to 25 recently closed regular web tabs, including tabs in closed windows.",
    schema: noArguments,
    async run() {
      const sessions = await chrome.sessions.getRecentlyClosed({
        maxResults: 25,
      });
      return succeed(
        sessions
          .flatMap((session) =>
            (session.tab
              ? [session.tab]
              : (session.window?.tabs ?? [])
            ).flatMap((tab) => {
              const url = publicUrl(tab.url);
              return url && !tab.incognito
                ? [
                    {
                      title: tab.title?.slice(0, 200),
                      url: url.slice(0, 1000),
                      closed: session.lastModified,
                    },
                  ]
                : [];
            }),
          )
          .slice(0, 25),
      );
    },
  });
  tools.add({
    ...read,
    name: "downloads_search",
    description:
      "Find up to 25 recent downloads by keyword. Returns filenames and status without local directory paths.",
    schema: z.strictObject({ query }),
    async run({ query }) {
      const items = await chrome.downloads.search({
        query: query ? [query] : [],
        orderBy: ["-startTime"],
        limit: 25,
      });
      return succeed(
        items
          .filter((item) => !item.incognito)
          .map((item) => ({
            name: item.filename.split(/[\\/]/).pop(),
            state: item.state,
            bytes: item.bytesReceived,
            started: item.startTime,
          })),
      );
    },
  });
  tools.add({
    ...read,
    name: "extensions_list",
    description:
      "Find installed extensions by name and see version and enabled state. Use empty text to list up to 100.",
    schema: z.strictObject({ query }),
    async run({ query }) {
      return succeed(
        (await chrome.management.getAll())
          .filter(
            (item) =>
              item.type === "extension" &&
              item.name.toLowerCase().includes(query.toLowerCase()),
          )
          .slice(0, 100)
          .map(({ name, version, enabled }) => ({ name, version, enabled })),
      );
    },
  });
}
