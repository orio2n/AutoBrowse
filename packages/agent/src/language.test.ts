import { describe, expect, it } from 'vitest';
import { detectLanguage } from './language';
import { renderExtraction, renderTurn } from './prompts';

describe('detectLanguage', () => {
  it.each([
    ["Va sur Wikipédia, ouvre l'article sur Lyon et clique sur la première image", 'French'],
    ['Quelle est la population de Lyon selon Wikipédia ?', 'French'],
    ['Open the shop and add the cheapest keyboard to the cart', 'English'],
    ['What is the total of invoice INV-2026-11?', 'English'],
    ['Abre la tienda y busca un teclado barato', 'Spanish'],
    ['Öffne Wikipedia und finde die Einwohnerzahl von Berlin', 'German'],
  ])('%s → %s', (goal, language) => {
    expect(detectLanguage(goal)).toBe(language);
  });

  it('stays silent when unsure', () => {
    expect(detectLanguage('INV-2026-11')).toBe(null);
    expect(detectLanguage('')).toBe(null);
  });
});

describe('answer language in prompts', () => {
  it('asks for the final texts in the goal language, and nothing for English goals', () => {
    const french = renderTurn({
      goal: 'Quelle est la population de Lyon ?',
      page: 'p',
      history: [],
    });
    expect(french[1]!.content).toMatch(/done, fail and ask_user in French\.$/);
    const english = renderTurn({ goal: 'What is the population of Lyon?', page: 'p', history: [] });
    expect(english[1]!.content).not.toMatch(/in French|in English/);
    expect(renderExtraction('population', 'p', 'French')[0]!.content).toContain('in French');
  });
});
