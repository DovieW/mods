type Reply = {
  error?: string;
  ok?: boolean;
  host?: { ascii: string; labels: { value: string; affected: boolean }[] };
  incognito?: boolean;
  url?: string;
};

export async function domainWarningRequest(
  type: string,
  payload: { token?: string; value?: string | boolean } = {},
) {
  const reply = await chrome.runtime.sendMessage<unknown, Reply | undefined>({
    target: "domain-warning",
    type,
    ...payload,
  });
  if (!reply) throw Error("This warning is no longer active.");
  if (reply.error) throw Error(reply.error);
  return reply;
}
