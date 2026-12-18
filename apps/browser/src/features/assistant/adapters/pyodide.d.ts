declare module "pyodide/pyodide.asm.mjs" {
  type Options = NonNullable<
    Parameters<typeof import("pyodide").loadPyodide>[0]
  >;
  const createModule: NonNullable<Options["createPyodideModule"]>;
  export default createModule;
}
