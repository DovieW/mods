import { parse, type Node } from "acorn";
import { simple } from "acorn-walk";

export function scriptEvidence(source: string) {
  const facts = new Set<string>();
  if (source.includes("_livRx"))
    facts.add(
      "Contains the _livRx marker observed in the Livigent investigation.",
    );
  if (source.length > 256 * 1024)
    return [
      ...facts,
      "Syntax inspection is limited to scripts of up to 256 KiB of text.",
    ];
  let tree: Node;
  try {
    tree = parse(source, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowReturnOutsideFunction: true,
    });
  } catch {
    try {
      tree = parse(source, {
        ecmaVersion: "latest",
        sourceType: "script",
        allowReturnOutsideFunction: true,
      });
    } catch {
      return [...facts, "The syntax parser couldn’t read this script."];
    }
  }
  try {
    simple(tree, {
      CallExpression(node) {
        const fn = node.callee;
        const token =
          fn.type === "Identifier"
            ? fn.name
            : fn.type === "MemberExpression" &&
                !fn.computed &&
                fn.property.type === "Identifier"
              ? fn.property.name
              : "";
        if (["fetch", "sendBeacon"].includes(token))
          facts.add(`Calls ${token}.`);
        if (token === "addEventListener")
          facts.add("Registers an event listener.");
        if (
          fn.type === "MemberExpression" &&
          fn.object.type === "Identifier" &&
          ["localStorage", "sessionStorage"].includes(fn.object.name)
        )
          facts.add(`Calls ${fn.object.name}.`);
      },
      AssignmentExpression(node) {
        const target = node.left;
        if (
          (target.type === "Identifier" && target.name === "fetch") ||
          (target.type === "MemberExpression" &&
            !target.computed &&
            target.property.type === "Identifier" &&
            target.property.name === "fetch")
        )
          facts.add("Assigns a value to fetch.");
      },
      ImportDeclaration() {
        facts.add("Declares a module import.");
      },
    });
  } catch {
    facts.add("Only part of the syntax could be inspected.");
  }
  return facts.size
    ? [...facts]
    : ["No recognized API calls or overrides found by the syntax checks."];
}
