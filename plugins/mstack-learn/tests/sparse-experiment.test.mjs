import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proposeSparse } from './fixtures/sparse-experiment.mjs';

const empty = Object.freeze({
  version: 1, status: 'ok', reason: 'no-match', lessons: Object.freeze([]), overBudgetId: null,
});
const terms = Object.freeze(['colorpalette', 'fix', 'theme']);
const generic = new Set(['after', 'before', 'check', 'fix', 'get', 'return', 'run', 'set', 'update']);
const lesson = { id: 'one', problem: 'Theme breaks color_palette.' };
const hit = { id: 'one', witness: ['color', 'palette', 'theme'] };

function probe(problem, query = terms) {
  return proposeSparse(empty, query, [{ id: 'one', problem }], generic);
}

test('a complete compound and independent word give one sorted witness', () => {
  assert.deepEqual(probe('Theme uses \u212Aey_map', ['fix', 'keymap', 'theme']),
    { id: 'one', witness: ['key', 'map', 'theme'] });
  for (const problem of ['Theme uses color_palette', 'COLOR-PALETTE in Theme', 'THEME: Color_Palette.']) {
    assert.deepEqual(probe(problem), hit);
  }
  assert.deepEqual(probe('Zebra uses middle_alpha and middle-alpha', ['fix', 'middlealpha', 'zebra']),
    { id: 'one', witness: ['alpha', 'middle', 'zebra'] });
  assert.deepEqual(probe('UI uses bar_foo near cafe\u0301', ['barfoo', 'café', 'ui']),
    { id: 'one', witness: ['bar', 'foo', 'ui'] });
});

test('only an ordinary empty result and validated long query may proceed', () => {
  for (const input of [
    null, ...['selected', 'over-budget', 'context', 'disabled', 'unavailable'].map(reason => ({ ...empty, reason })),
    { ...empty, lessons: [lesson] }, { ...empty, overBudgetId: 'one' }, { ...empty, version: 2 }, { ...empty, status: 'error' },
  ]) assert.equal(proposeSparse(input, terms, [lesson], generic), null);
  for (const query of [
    ['a'.repeat(33), 'colorpalette', 'theme'],
    ['colorpalette', 'theme', ...Array.from({ length: 23 }, (_, i) => 'word' + String(i).padStart(2, '0'))],
    ['colorpalette', 'theme'], [...terms].reverse(), ['colorpalette', 'colorpalette', 'theme'],
    ['Colorpalette', 'fix', 'theme'], ['cafe\u0301', 'colorpalette', 'theme'], ['color_palette', 'fix', 'theme'],
  ]) assert.equal(probe(lesson.problem, query), null);
  assert.equal(proposeSparse(empty, terms, [lesson], ['fix']), null);
  assert.equal(proposeSparse(empty, terms, [lesson], new Set()), null);
  assert.equal(proposeSparse(empty, terms, [], generic), null);
  assert.equal(proposeSparse(empty, terms, [lesson, { ...lesson, problem: 'Other' }], generic), null);
});

test('generic, short, numeric and repeated components cannot supply a second anchor', () => {
  for (const name of [
    'get_palette', 'color_set', 'check_cache', 'ab_palette', 'color_xy', 'ui_palette', 'color2_palette',
    'color_palette2', '2color_palette', 'color_color', 'ret_urn', 'bef_ore',
  ]) assert.equal(probe('Theme uses ' + name, ['fix', 'theme', name.replace('_', '')].sort()), null, name);
  for (const word of ['update', 'café', 'v2', 'color', 'palette', 'colorpalette']) {
    const query = word === 'colorpalette' ? ['colorpalette', 'fix', 'run'] : [word, 'colorpalette', 'fix'].sort();
    assert.equal(probe(word + ' breaks color_palette', query), null, word);
  }
  assert.equal(probe('Only color_palette without anchor'), null);
  assert.equal(probe('theme_reset breaks color_palette', ['colorpalette', 'fix', 'themereset']), null);
});

test('reject partial identifiers, spelling guesses and non-ASCII word boundaries', () => {
  for (const name of [
    'dark_color_palette', 'color_palette_mode', 'dark-color-palette', 'color_palette-mode', 'color-palette_mode',
    '_color_palette', 'color_palette_', '-color-palette', 'color-palette-', 'color__palette', 'color--palette',
    'mycolor_palette', 'color_palettes', 'color_palett\u0301e', 'color_paletteé', 'écolor_palette', 'color_paletteλ',
    'color_palette\u0301', 'color_palette\u0336', 'ｃｏｌｏｒ＿ｐａｌｅｔｔｅ', 'color palette', 'color.palette',
    'color/palette', 'color:palette', 'colorPalette', 'color\u2010palette', 'colors_palette', 'colour_palette', 'palette_color',
  ]) assert.equal(probe('Theme uses ' + name), null, name);
  for (const word of ['Theme\u0301', 'Theme\u0336', 'Themeé', 'Themes', 'Subtheme', 'Theme2']) {
    assert.equal(probe(word + ' uses color_palette'), null, word);
  }
  assert.equal(probe('Theme uses \u0130nput_mode', ['fix', 'nputmode', 'theme']), null);
});

test('multiple witnesses or competing records veto recovery', () => {
  const other = { id: 'two', problem: 'Theme layout resets color-palette' };
  for (const query of [terms, ['colorpalette', 'layout', 'theme']]) {
    assert.equal(proposeSparse(empty, query, [lesson, other], generic), null);
  }
  assert.equal(probe('Theme uses color_palette and palette_color', ['colorpalette', 'palettecolor', 'theme']), null);
  assert.equal(probe('Theme uses cart_item and carti_tem', ['cartitem', 'fix', 'theme']), null);
  assert.equal(probe('Theme uses font_scale and color_palette', ['colorpalette', 'fontscale', 'theme']), null);
});

test('only the problem and identifier are visible to the proposal', () => {
  const row = { ...lesson };
  for (const key of ['label', 'labels', 'expected', 'expectedIds', 'status', 'cause', 'prevention']) {
    Object.defineProperty(row, key, { enumerable: true, get() { assert.fail('unexpected read of ' + key); } });
  }
  assert.deepEqual(proposeSparse(empty, terms, Object.freeze([Object.freeze(row)]), generic), hit);
});
