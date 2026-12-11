import { describe, expect, test } from 'vite-plus/test';
import { htmlToText } from './html.ts';

describe('htmlToText', () => {
  test('turns list items into dashed lines', () => {
    expect(htmlToText('<ul><li>One</li><li>Two</li></ul>')).toBe('- One\n- Two');
  });

  test('decodes entities and drops tags', () => {
    expect(htmlToText('<p><strong>R&amp;D</strong> &rsquo;25</p>')).toBe('R&D ’25');
    expect(htmlToText('&#8377;25,000')).toBe('₹25,000');
  });

  test('collapses runs of blank lines', () => {
    expect(htmlToText('<p>A</p><p></p><p></p><p>B</p>')).toBe('A\n\nB');
  });
});
