/* MASAR core: route graph, Dijkstra planner and destination-name resolver.
 *
 * This file has no DOM access so it can be loaded by the website (as a plain
 * <script>, exposing window.MasarCore) and by the Node tests (require()).
 *
 * The graph and the neighbour order MUST stay identical to dijkstra() in
 * firmware/MASAR_Uno/MASAR_Uno.ino. tests/uno-parity.test.cjs compiles the
 * real firmware function and checks both planners agree path-for-path.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MasarCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const COLS = 5;
  const ROWS = 3;
  const H_COST = 100; // horizontal edge cost (graph units, not metres)
  const V_COST = 80;  // vertical edge cost

  const NODES = Array.from({ length: COLS * ROWS }, (_, index) => ({
    index,
    row: Math.floor(index / COLS),
    col: index % COLS,
    x: 58 + (index % COLS) * 110,
    y: 52 + Math.floor(index / COLS) * 92,
  }));

  const BAYS = [
    { number: 1, node: 0, name: { en: "Main gate", ar: "البوابة الرئيسية" }, icon: "gate.svg", ramp: true, aliases: ["gate", "main gate", "entrance", "البوابة", "بوابة", "المدخل"] },
    { number: 2, node: 2, name: { en: "Clinic", ar: "العيادة" }, icon: "clinic.svg", ramp: true, aliases: ["clinic", "hospital", "medical", "العيادة", "عيادة", "المستشفى"] },
    { number: 3, node: 4, name: { en: "Garden", ar: "الحديقة" }, icon: "garden.svg", ramp: false, aliases: ["garden", "park", "الحديقة", "حديقة", "المنتزه"] },
    { number: 4, node: 10, name: { en: "Library", ar: "المكتبة" }, icon: "library.svg", ramp: true, aliases: ["library", "books", "المكتبة", "مكتبة"] },
    { number: 5, node: 12, name: { en: "Prayer room", ar: "المصلى" }, icon: "prayer.svg", ramp: true, aliases: ["prayer", "prayer room", "mosque", "musalla", "المصلى", "مصلى", "المسجد"] },
    { number: 6, node: 14, name: { en: "South exit", ar: "المخرج الجنوبي" }, icon: "exit.svg", ramp: false, aliases: ["exit", "south exit", "south", "المخرج", "مخرج", "المخرج الجنوبي"] },
  ];

  const edgeKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const edgeCost = (a, b) => (NODES[a].row !== NODES[b].row ? V_COST : H_COST);

  function pathCost(path) {
    let total = 0;
    for (let i = 1; i < path.length; i += 1) total += edgeCost(path[i - 1], path[i]);
    return total;
  }

  /**
   * Dijkstra on the 5x3 grid.
   * @param {number} from start node index
   * @param {number} to destination node index
   * @param {(a:number,b:number)=>boolean} [isBlocked] true when the edge a-b is blocked
   * @returns {number[]|null} node indices from..to, or null when unreachable
   *
   * Neighbour order is east, west, south, north, and ties are broken by the
   * lowest node index. This mirrors the Uno sketch exactly.
   */
  function shortestPath(from, to, isBlocked) {
    const blocked = typeof isBlocked === "function" ? isBlocked : () => false;
    const count = NODES.length;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= count || to >= count) return null;
    const distance = Array(count).fill(Infinity);
    const previous = Array(count).fill(-1);
    const visited = Array(count).fill(false);
    distance[from] = 0;
    for (let i = 0; i < count; i += 1) {
      let current = -1;
      for (let j = 0; j < count; j += 1) {
        if (!visited[j] && Number.isFinite(distance[j]) && (current < 0 || distance[j] < distance[current])) current = j;
      }
      if (current < 0) break;
      visited[current] = true;
      if (current === to) break;
      const { row, col } = NODES[current];
      const neighbours = [];
      if (col < COLS - 1) neighbours.push(current + 1);     // east
      if (col > 0) neighbours.push(current - 1);            // west
      if (row < ROWS - 1) neighbours.push(current + COLS);  // south
      if (row > 0) neighbours.push(current - COLS);         // north
      for (const next of neighbours) {
        if (blocked(current, next)) continue;
        const candidate = distance[current] + edgeCost(current, next);
        if (candidate < distance[next]) {
          distance[next] = candidate;
          previous[next] = current;
        }
      }
    }
    if (!Number.isFinite(distance[to])) return null;
    const path = [];
    for (let node = to; node !== -1; node = previous[node]) {
      path.unshift(node);
      if (node === from) break;
    }
    return path[0] === from ? path : null;
  }

  /* ---------- Destination-name resolver (English + Arabic) ---------- */

  const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
  const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

  /** Lower-case, strip Arabic diacritics/tatweel, unify alef/ya/ta-marbuta variants and digits. */
  function normalise(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
      .replace(/[ً-ٰٟـ]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[.,!?،؛:؟"'()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const NUMBER_WORDS = {};
  for (const [word, n] of Object.entries({
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
    "واحد": 1, "واحده": 1, "اثنان": 2, "اثنين": 2, "اثنان": 2, "ثلاثه": 3, "ثلاث": 3, "اربعه": 4, "اربع": 4, "خمسه": 5, "خمس": 5, "سته": 6, "ست": 6,
  })) NUMBER_WORDS[normalise(word)] = n;

  const PREFIX = "(?:bay|stop|station|number|no|موقف|محطه|رقم)?\\s*";
  const NUMERIC = new RegExp(`^${PREFIX}([1-6])$`);
  const WORD_NUM = new RegExp(`^${PREFIX}(${Object.keys(NUMBER_WORDS).join("|")})$`);

  /**
   * Match free text (typed or spoken) to a bay. Returns the bay or null.
   * The longest matching alias wins; if two different stops tie, the phrase is
   * ambiguous and null is returned rather than guessing.
   */
  function resolveBay(value) {
    const text = normalise(value);
    if (!text) return null;
    const numeric = text.match(NUMERIC);
    if (numeric) return BAYS[Number(numeric[1]) - 1];
    const word = text.match(WORD_NUM);
    if (word) return BAYS[NUMBER_WORDS[word[1]] - 1];

    let best = null;
    let bestLength = 0;
    let ambiguous = false;
    for (const bay of BAYS) {
      for (const alias of bay.aliases) {
        const a = normalise(alias);
        if (!a || !text.includes(a)) continue;
        if (a.length > bestLength) { best = bay; bestLength = a.length; ambiguous = false; }
        else if (a.length === bestLength && best && best.number !== bay.number) ambiguous = true;
      }
    }
    return ambiguous ? null : best;
  }

  return { COLS, ROWS, H_COST, V_COST, NODES, BAYS, edgeKey, edgeCost, pathCost, shortestPath, normalise, resolveBay };
});
