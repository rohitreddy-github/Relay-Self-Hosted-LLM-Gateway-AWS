/** Every line holds words that exclude each other. Synonyms are joined with a slash. */
const OPPOSITES = `
  enable/activate disable/deactivate
  horizontal/horizontally vertical/vertically
  start/begin/started/began end/finish/ended/finished
  increase/raise decrease/reduce
  import export
  encode decode
  encrypt decrypt
  buy sell
  maximum/max/largest/biggest/highest minimum/min/smallest/lowest
  longest shortest
  oldest newest
  before after
  first last
  add/insert remove/delete/drop
  upgrade downgrade
  old new
  local remote
  ascending descending
  advantages/benefits/pros disadvantages/risks/cons
  gain lose
  block unblock
  open close
  left right
  hot cold
  even odd
  boiling freezing
  cheap/cheapest expensive
  breakfast lunch dinner
  morning evening night
  monday tuesday wednesday thursday friday saturday sunday
  second/seconds minute/minutes hour/hours day/days week/weeks month/months year/years
`;

/** Units change the answer even if only one of the questions names one. */
const UNITS = `
  metre/metres/meter/meters/m kilometre/kilometres/kilometer/kilometers/km
  centimetre/centimetres/centimeter/centimeters/cm millimetre/millimetres/millimeter/millimeters/mm
  mile/miles foot/feet/ft inch/inches yard/yards acre/acres hectare/hectares
  gram/grams/g kilogram/kilograms/kg pound/pounds/lb/lbs ounce/ounces/oz
  litre/litres/liter/liters gallon/gallons celsius fahrenheit kelvin
  dollar/dollars/usd euro/euros/eur rupee/rupees/inr
  lakh/lakhs crore/crores million/millions billion/billions
  kb/kilobyte/kilobytes mb/megabyte/megabytes gb/gigabyte/gigabytes tb/terabyte/terabytes
`;

const OPPOSITE_GROUPS = OPPOSITES.trim()
  .split('\n')
  .map((line) => toLookup(line));
const UNIT_LOOKUP = toLookup(UNITS);

/** Whether the questions name opposite things, such as "enable" and "disable". */
export function haveOpposites(a: Set<string>, b: Set<string>): boolean {
  return OPPOSITE_GROUPS.some((group) => {
    const left = meanings(a, group);
    const right = meanings(b, group);
    return left.size > 0 && right.size > 0 && !equal(left, right);
  });
}

export function haveSameUnits(a: Set<string>, b: Set<string>): boolean {
  return equal(unitsOf(a), unitsOf(b));
}

/** Also finds the unit in "5kg". */
function unitsOf(words: Set<string>): Set<string> {
  return meanings(
    new Set([...words].map((word) => word.replace(/^\d+(?=\p{L})/u, ''))),
    UNIT_LOOKUP,
  );
}

const DIRECTION = new Set(['to', 'into', 'from', 'than']);
/** How far from a direction word the things it connects may be. */
const REACH = 3;

/**
 * Whether two things have swapped their places, as in "from Delhi to Mumbai" and "from Mumbai
 * to Delhi". Embeddings hardly notice the order of words.
 */
export function haveSwappedDirection(a: string[], b: string[]): boolean {
  const left = connections(a);
  return [...connections(b)].some((connection) => {
    const [from, to] = connection.split(' ');
    return from !== to && left.has(`${to} ${from}`);
  });
}

/** Pairs written as "origin destination". */
function connections(words: string[]): Set<string> {
  const pairs = new Set<string>();
  words.forEach((word, index) => {
    if (!DIRECTION.has(word)) return;
    const before = nearby(words.slice(Math.max(0, index - REACH), index).reverse());
    const after = nearby(words.slice(index + 1, index + 1 + REACH));
    // "to Mysuru from Bengaluru" means the same as "from Bengaluru to Mysuru".
    const [origins, destinations] = word === 'from' ? [after, before] : [before, after];
    for (const origin of origins) {
      for (const destination of destinations) pairs.add(`${origin} ${destination}`);
    }
  });
  return pairs;
}

const FILLERS = new Set(['a', 'an', 'the', 'my', 'of', 'in', 'on', 'is', 'do', 'i', 'and']);

function nearby(words: string[]): string[] {
  const end = words.findIndex((word) => DIRECTION.has(word));
  return (end < 0 ? words : words.slice(0, end)).filter((word) => !FILLERS.has(word));
}

/** Maps each word to the first of its synonyms. */
function toLookup(groups: string): Map<string, string> {
  return new Map(
    groups
      .trim()
      .split(/\s+/)
      .flatMap((synonyms) => {
        const words = synonyms.split('/');
        return words.map((word) => [word, words[0] ?? word] as const);
      }),
  );
}

function meanings(words: Set<string>, lookup: Map<string, string>): Set<string> {
  return new Set([...words].flatMap((word) => lookup.get(word) ?? []));
}

function equal(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item));
}
