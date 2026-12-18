// Only the native Screenshot Tools launcher passes this argument.
// The browser host uses framed stdin and never forwards user arguments.
if (process.argv[2] === "--desktop-screenshot-tools") {
  process.argv.splice(2, 1);
  await import("../mods/screenshot-tools/src/index");
} else if (process.argv[2] === "--desktop-browser-actions") {
  await import("../../browser/src/native-ai/playwright");
} else {
  await import("../../browser/src/native-ai/main");
}
