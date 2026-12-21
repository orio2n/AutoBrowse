/**
 * Which language a goal is written in, so the agent answers in it. Small models ignore a general
 * "answer in the goal's language" rule but follow "Write the result in French". A word-list guess
 * is enough for goals, which are short and full of function words.
 */

const words = (list: string) => list.split(' ');

/** Frequent words of goals, per language. */
const WORDS: Record<string, readonly string[]> = {
  English: words('the and of to in on what is open go find click my for with from how search'),
  French: words(
    'le la les des du de et est sur va vas ouvre clique cliquer trouve quelle quel dans pour une un avec moi mon ma mes cherche aller',
  ),
  Spanish: words('el la los las de del y es en ve abre haz clic busca cuál qué para con una un mi'),
  German: words(
    'der die das und ist auf zu gehe öffne klicke finde was wie mit für ein eine mein den dem',
  ),
  Italian: words('il lo gli della di e è su vai apri clicca trova qual cosa per con una un mio'),
  Portuguese: words(
    'o os as do da dos e é em vá abra clique encontre qual para com uma um meu não',
  ),
};

/** Letters that point to one language when present. */
const LETTERS: Record<string, RegExp> = {
  French: /[àâçéèêëîïôûùœ]/i,
  Spanish: /[ñ¿¡]/i,
  German: /[äöüß]/i,
  Portuguese: /[ãõ]/i,
};

/** The language of `text` as an English name, or null when unsure. */
export function detectLanguage(text: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  if (words.length === 0) return null;
  const scores = new Map<string, number>();
  for (const [language, list] of Object.entries(WORDS)) {
    const set = new Set(list);
    let score = words.reduce((sum, word) => {
      // "l'article", "qu'est" → the part before the apostrophe is a French article or pronoun.
      const head = word.includes("'") ? word.split("'")[0]! : word;
      return sum + (set.has(word) || set.has(head) ? 1 : 0);
    }, 0);
    if (LETTERS[language]?.test(text)) score += 1.5;
    scores.set(language, score);
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (!best || best[1] < 1) return null;
  if (second && best[1] - second[1] < 1) return null;
  return best[0];
}
