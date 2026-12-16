export class AiProviderRequestError extends Error {
  readonly status: number | undefined;

  constructor(status: unknown, message: string) {
    super(message);
    this.status =
      typeof status === "number" && status >= 100 && status <= 599
        ? status
        : undefined;
  }
}

export function providerFailure(status: unknown) {
  if (status === 401 || status === 403)
    return new AiProviderRequestError(
      status,
      "The provider rejected the API key or model access.",
    );
  if (status === 429)
    return new AiProviderRequestError(
      status,
      "The provider reached its rate or quota limit.",
    );
  if (status === 400 || status === 404 || status === 422)
    return new AiProviderRequestError(
      status,
      "Check the provider URL, model, service tier, and reasoning effort.",
    );
  return new AiProviderRequestError(
    status,
    "The provider could not complete the request.",
  );
}
