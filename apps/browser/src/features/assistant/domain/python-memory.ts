// Sync only a small vocabulary of reusable parsing operations. Reject each
// unknown identifier and literal, even inside otherwise valid Python. The
// interpreter normalizes source before this check, removing comments. Always
// recheck at the storage boundary in case a different device wrote the entry.
const names = new Set(
  `
and as assert break continue def elif else False for from if import in is
lambda None not or pass return True try except ValueError TypeError KeyError
IndexError sum list next any all dict set tuple len str min max float int
enumerate sorted reversed range zip print bool isinstance round filter map
abs page parameter bs4 BeautifulSoup html5lib html lxml etree regex re
json csv datetime date time dateutil parser io StringIO Counter collections
statistics mean median soup doc tree element elements tag tags main article
body text content header headers title headings table tables row rows cells
cell col cols link links item items value values key keys match matches
pattern group groups findall sub splitlines split strip lower upper casefold
startswith endswith get get_text find find_all select select_one append extend
join replace count search dumps loads parse xpath fromstring itertext string
strings stripped_strings name clean node nodes extract data result results out
lines line words word numbers number total first last index reverse separator
a b c d e f g h i j k m n p r s t v x y z
`
    .trim()
    .split(/\s+/),
);
const strings = new Set([
  "",
  " ",
  ",",
  ", ",
  " | ",
  ":",
  ": ",
  "-",
  ".",
  "\\n",
  "\\t",
  "html.parser",
  "html5lib",
  "lxml",
  "html",
  "main",
  "article",
  "header",
  "section",
  "div",
  "span",
  "p",
  "strong",
  "a",
  "ol",
  "ul",
  "li",
  "dl",
  "dd",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "title",
  "time",
  "table",
  "thead",
  "tbody",
  "th",
  "tr",
  "td",
  "caption",
  "td, th",
  "th, td",
  "table tr",
  "body",
  "role",
  "alt",
]);
const lex =
  /[a-zA-Z_]\w*|\d+|'(?:[^'\\\n]|\\[nt])*'|[ \n(){}[\],.:=*+\-/%<>!|&]/gy;
export function reusablePython(source: string) {
  if (!source || source.length > 3000) return false;
  lex.lastIndex = 0;
  for (;;) {
    const token = lex.exec(source)?.[0];
    if (!token) return false;
    if (token.startsWith("'")) {
      if (!strings.has(token.slice(1, -1))) return false;
    } else if (/^\d/.test(token)) {
      if (token.length > 2) return false;
    } else if (/^\w/.test(token) && !names.has(token)) return false;
    if (lex.lastIndex === source.length) return true;
  }
}
