export function checkBundles(metadata, scripts) {
  const errors = [];
  function filesFor(name, visited = new Set()) {
    if (visited.has(name)) return [];
    visited.add(name);
    const output = metadata.outputs[name];
    if (!output) return [];
    return [
      ...Object.keys(output.inputs),
      ...(output.imports ?? []).flatMap((file) => filesFor(file, visited)),
    ];
  }
  const outputs = Object.keys(metadata.outputs);
  function reachable(name, visited = new Set()) {
    if (visited.has(name)) return visited;
    visited.add(name);
    for (const imported of metadata.outputs[name]?.imports ?? [])
      reachable(imported, visited);
    return visited;
  }
  const providerViews = new Set(
    outputs
      .filter((name) => /\/(options|assistant)\.js$/.test(name))
      .flatMap((name) => [...reachable(name)]),
  );
  const other = new Set(
    outputs
      .filter(
        (name) =>
          !name.includes("/chunks/") &&
          !/\/(options|assistant)\.js$/.test(name),
      )
      .flatMap((name) => [...reachable(name)]),
  );
  const nonAssistant = new Set(
    outputs
      .filter(
        (name) => !name.includes("/chunks/") && !name.endsWith("/assistant.js"),
      )
      .flatMap((name) => [...reachable(name)]),
  );
  for (const name of outputs) {
    if (!name.endsWith(".js")) continue;
    const inputs = filesFor(name);
    if (inputs.some((file) => /node_modules\/(react|react-dom)\//.test(file)))
      errors.push(`${name}: native React was bundled`);
    if (
      /\/(background|offscreen)\.js$/.test(name) &&
      inputs.some((file) => file.includes("@tanstack/redact"))
    )
      errors.push(`${name}: UI renderer in non-UI context`);
    if (inputs.some((file) => /^(tests|experiments)\//.test(file)))
      errors.push(`${name}: test or experiment code was bundled`);
    if (
      inputs.some(
        (file) =>
          file.startsWith("src/native-ai/") ||
          (file.startsWith("node_modules/openai/") &&
            (!providerViews.has(name) || other.has(name))),
      )
    )
      errors.push(`${name}: native OpenAI companion code was bundled`);
    if (
      nonAssistant.has(name) &&
      inputs.some((file) => file.startsWith("node_modules/@openai/agents-"))
    )
      errors.push(`${name}: Agents SDK outside the assistant`);
    if (
      /\/(popup|launcher)\.js$/.test(name) &&
      inputs.some((file) =>
        /\/workspace\/ui\/(?:options|options-bootstrap|settings-panels|rule-preview|site-access)\.tsx?$/.test(
          file,
        ),
      )
    )
      errors.push(`${name}: Options views were bundled`);
    if (
      name.endsWith("/background.js") &&
      inputs.some(
        (file) => file.includes("/ui/") || file.includes("/offscreen/"),
      )
    )
      errors.push(`${name}: worker depends on a DOM/UI context`);
    if (
      /ModsTest|ModsUiFixture|globalThis\.runtime|importScripts\(/.test(
        scripts[name] ?? "",
      )
    )
      errors.push(`${name}: legacy or test runtime bridge was emitted`);
  }
  return errors;
}
