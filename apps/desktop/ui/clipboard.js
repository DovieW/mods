// CopyQ 16 script. Input is JSON over stdin, never executable user text.
function fingerprint(row) {
  // Hash the individual formats without compressing large images into another archive.
  var item = getItem(row);
  return JSON.stringify(
    Object.keys(item)
      .sort()
      .map(function (format) {
        return [format, str(sha256sum(item[format]))];
      })
  );
}
function run(p) {
  var key = "desktopMods/clipboard";
  var saved = JSON.parse(
    str(settings(key)) === "undefined" ? "{}" : str(settings(key))
  );
  var name = "Desktop Mods · Clipboard exclusions";
  var history = str(config("clipboard_tab"));
  if (tab().indexOf(history) < 0)
    return { error: "Open CopyQ and select a clipboard history tab first." };
  tab(history);
  if (p.action === "save") {
    var tabs = tab();
    for (var i = 0; i < tabs.length; ++i) {
      tab(tabs[i]);
      if (size() > p.options.maxitems)
        return {
          error:
            "Keep at least " +
            size() +
            " items to avoid deleting existing clips."
        };
    }
    tab(history);
    var list = commands().filter(function (c) {
      return c.name !== name;
    });
    if (p.titles.length || p.phrases.length) {
      list.unshift({
        name: name,
        automatic: true,
        cmd:
          "copyq: var rules = JSON.parse(str(settings('desktopMods/clipboard')));" +
          "function matches(text, parts){ text = str(text).toLowerCase(); return parts.some(function(part){return text.indexOf(part)>=0;}); }" +
          "if(matches(data(mimeWindowTitle),rules.titles)||matches(data(mimeText),rules.phrases))ignore();"
      });
    }
    settings(
      key,
      JSON.stringify({
        titles: p.titles,
        phrases: p.phrases,
        options: p.options
      })
    );
    setCommands(list);
    Object.keys(p.options).forEach(function (k) {
      config(k, p.options[k]);
    });
    saved = p;
  }
  if (p.action === "load" || p.action === "save") {
    var opts = {};
    [
      "maxitems",
      "clipboard_mime_size_limit",
      "check_clipboard",
      "activate_pastes",
      "move",
      "text_wrap",
      "save_filter_history"
    ].forEach(function (k) {
      opts[k] = str(config(k));
    });
    return {
      options: opts,
      titles: saved.titles || [],
      phrases: saved.phrases || [],
      count: size()
    };
  }
  if (p.action === "pick") {
    if (p.tab !== history || p.row >= size() || fingerprint(p.row) !== p.token)
      return { error: "History changed. Refresh and choose the item again." };
    select(p.row);
    return { copied: true };
  }
  var remaining = 2097152,
    rows = [],
    needle = p.search.toLowerCase(),
    total = size(),
    n = p.start;
  for (; n < total && rows.length < 30 && n < p.start + 1500; ++n) {
    var formats = str(read("?", n));
    var text = /^text\/plain$/m.test(formats)
      ? str(read("text/plain", n)).trim()
      : "";
    var image = /^image\//m.test(formats);
    var label = text || (image ? "Image" : formats.split("\n")[0] || "Data");
    if (needle && label.toLowerCase().indexOf(needle) < 0) continue;
    var preview = "";
    if (image && remaining && /^image\/png$/m.test(formats)) {
      var png = read("image/png", n);
      if (png.length <= remaining && png.length <= 524288) {
        preview = str(toBase64(png));
        remaining -= png.length;
      }
    }
    rows.push({
      preview: preview,
      row: n,
      tab: history,
      label: label.slice(0, 180).replace(/\s+/g, " "),
      image: image,
      token: fingerprint(n)
    });
  }
  return {
    rows: rows,
    next: n,
    total: total,
    paste: str(config("activate_pastes")) === "true"
  };
}
print(JSON.stringify(run(request)));
