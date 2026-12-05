/**
 * PB-10 A (Dipak, 4 Dec 2026) · an event's skill level, free text ("3.5", "4.0+",
 * "Beginner"): the server keeps it in the category (trimmed), refuses a non-text
 * or a label over 40 characters, names it in the category words, and never uses
 * it to refuse a player (self-declared; SportClan's rating is on another scale).
 */
import { categoryLabel, categoryProblem, categoryRefusal, settingsRefusal, storedCategory, storedSettings } from '../utils/tournamentSettings';

test('accepted as text up to 40 characters (trimmed); a number or a longer label refused', () => {
  expect(categoryRefusal({ skillLabel: '3.5' })).toBeNull();
  expect(categoryRefusal({ skillLabel: ` ${'x'.repeat(40)} ` })).toBeNull();
  expect(categoryRefusal({ skillLabel: 'x'.repeat(41) })?.error).toMatch(/skill level is a short label \(up to 40 characters\)/);
  expect(categoryRefusal({ skillLabel: 4 })?.error).toMatch(/skill level/);
  expect(settingsRefusal('pickleball', 'knockout', { category: { skillLabel: 'x'.repeat(41) } })?.error).toMatch(/skill level/);
  expect(settingsRefusal('pickleball', 'knockout', { category: { gender: 'mixed', skillLabel: '3.5' } })).toBeNull();
});

test('stored trimmed with spaces squeezed; blank = none', () => {
  expect(storedCategory({ skillLabel: '  4.0 +  ' })).toEqual({ skillLabel: '4.0 +' });
  expect(storedCategory({ skillLabel: '\t ' })).toBeNull();
  expect(storedSettings({ category: { gender: 'mixed', skillLabel: ' 3.5 ' } }).category).toEqual({ gender: 'mixed', skillLabel: '3.5' });
});

test('named in the category words; never refuses a player', () => {
  expect(categoryLabel({ gender: 'mixed', skillLabel: '3.5', minAge: 50 }, 'pickleball')).toBe('Mixed · Skill level 3.5 · 50 and over');
  expect(categoryProblem({ skillLabel: '5.0' }, [{ name: 'Asha', gender: 'female', dob: '1990-01-01', rating: 900 }], new Date('2026-12-05'))).toBeNull();
});
