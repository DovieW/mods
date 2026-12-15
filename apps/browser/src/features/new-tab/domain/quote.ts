// Follow docs/new-tab-quotes.md. Pinned choices use array indices.
const firstQuote = {
  text: "When in doubt, flail about",
  author: "Sean Goedecke",
  url: "https://www.seangoedecke.com/when-in-doubt-flail-about/",
  date: "Nov 23, 2026",
};

export const quotes = [
  firstQuote,
  {
    text: "Do androids dream of electric sheep?",
    author: "Philip K. Dick",
    url: "https://www.penguinrandomhouse.com/books/40617/do-androids-dream-of-electric-sheep-by-philip-k-dick/",
    date: "1968",
  },
  {
    text: "You can just ask AI to do things",
    author: "Sean Goedecke",
    url: "https://www.seangoedecke.com/you-can-just-ask-ai-to-do-things/",
    date: "Oct 29, 2026",
  },
  {
    text: "Just pick the smarter model",
    author: "Sean Goedecke",
    url: "https://www.seangoedecke.com/just-pick-the-smarter-model/",
    date: "Nov 29, 2026",
  },
  {
    text: "Neural net training is a leaky abstraction",
    author: "Andrej Karpathy",
    url: "https://karpathy.github.io/2019/04/25/recipe/",
    date: "Apr 25, 2019",
  },
  {
    text: "Can machines think?",
    author: "Alan Turing",
    url: "https://courses.csail.mit.edu/6.803/pdf/turing.pdf#page=1",
    date: "Oct 1950",
  },
  {
    text: "What important problems are you working on?",
    author: "Richard Hamming",
    url: "https://www.cs.virginia.edu/~robins/YouAndYourResearch.html",
    date: "Mar 7, 1986",
  },
  {
    text: "People understand what they can see.",
    author: "Bret Victor",
    url: "https://worrydream.com/LearnableProgramming/",
    date: "Sep 2012",
  },
  {
    text: "Sometimes raw data is lacking and in its absence more intelligence does not help.",
    author: "Dario Amodei",
    url: "https://darioamodei.com/essay/machines-of-loving-grace",
    date: "Oct 2024",
  },
  {
    text: "The first principle is that you must not fool yourself—and you are the easiest person to fool.",
    author: "Richard Feynman",
    url: "https://fs.blog/cargo-cult-science/",
    date: "1974",
  },
  {
    text: "Do things that don’t scale",
    author: "Paul Graham",
    url: "https://paulgraham.com/ds.html",
    date: "Jul 2013",
  },
  {
    text: "Elegance and intelligence are anticorrelated",
    author: "Sean Goedecke",
    url: "https://www.seangoedecke.com/elegance-and-intelligence-are-anticorrelated/",
    date: "Oct 30, 2026",
  },
  {
    text: "What requirements don’t you have?",
    author: "Sean Goedecke",
    url: "https://www.seangoedecke.com/what-requirements-dont-you-have/",
    date: "Oct 19, 2026",
  },
  {
    text: "Reality has a surprising amount of detail",
    author: "John Salvatier",
    url: "https://johnsalvatier.org/blog/2017/reality-has-a-surprising-amount-of-detail",
    date: "May 13, 2017",
  },
  {
    text: "Attention is all you need",
    author: "Ashish Vaswani and coauthors",
    url: "https://arxiv.org/abs/1706.03762",
    date: "Jun 12, 2017",
  },
  {
    text: "Attention is your scarcest resource",
    author: "Ben Kuhn",
    url: "https://www.benkuhn.net/attention/",
    date: "Jul 29, 2020",
  },
  {
    text: "Machines take me by surprise with great frequency.",
    author: "Alan Turing",
    url: "https://people.csail.mit.edu/brooks/idocs/compmach.pdf#page=18",
    date: "Oct 1950",
  },
  {
    text: "You have to beat the models at something",
    author: "Sean Goedecke",
    url: "https://www.seangoedecke.com/you-have-to-beat-the-models-at-something/",
    date: "Aug 30, 2026",
  },
  {
    text: "Asking questions is a superpower",
    author: "Julia Evans",
    url: "https://jvns.ca/blog/2014/06/13/asking-questions-is-a-superpower/",
    date: "Jun 13, 2014",
  },
  {
    text: "Nobody here writes code by hand any more",
    author: "Grigory Sapunov",
    url: "https://gonzoml.substack.com/p/nobody-here-writes-code-by-hand-any",
    date: "Nov 4, 2026",
  },
  {
    text: "Choose boring technology",
    author: "Dan McKinley",
    url: "https://mcfunley.com/choose-boring-technology",
    date: "Mar 30, 2015",
  },
  {
    text: "An ultraintelligent machine could design even better machines.",
    author: "I. J. Good",
    url: "https://gwern.net/doc/ai/1966-good.pdf#page=3",
    date: "1966",
  },
  {
    text: "Become one with the data",
    author: "Andrej Karpathy",
    url: "https://karpathy.github.io/2019/04/25/recipe/",
    date: "Apr 25, 2019",
  },
  {
    text: "If you’re using an LLM to write code without even running it yourself, what are you doing?",
    author: "Simon Willison",
    url: "https://simonwillison.net/2025/Mar/2/hallucinations-in-code/",
    date: "Mar 2, 2025",
  },
  {
    text: "What is it like to be a bat?",
    author: "Thomas Nagel",
    url: "https://www.acsu.buffalo.edu/~dgthomas/Nagel_Whatisitliketobeabat.pdf#page=1",
    date: "Oct 1974",
  },
];

export function quoteFor(date: Date) {
  return quotes[localDayNumber(date) % quotes.length] ?? firstQuote;
}

export function localDayNumber(date: Date) {
  return (
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  );
}

export function nextLocalDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}
