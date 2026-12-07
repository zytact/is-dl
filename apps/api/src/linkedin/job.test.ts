import { describe, expect, test } from 'vite-plus/test';
import { array, constantFrom, forAll, oneOf, record, string } from '../property.ts';
import { linkedinJobUrl, parseTopCardMeta, withoutExpandLabel } from './job.ts';

describe('linkedinJobUrl', () => {
  test('builds a stable permalink when the search URL has a job id', () => {
    expect(
      linkedinJobUrl('https://www.linkedin.com/jobs/search/?currentJobId=4457951321&f_JT=I&f_WT=2'),
    ).toBe('https://www.linkedin.com/jobs/view/4457951321/');
  });

  test('keeps the current URL when LinkedIn provides no job id', () => {
    const currentUrl = 'https://www.linkedin.com/jobs/search/?keywords=developer';
    expect(linkedinJobUrl(currentUrl)).toBe(currentUrl);
  });
});

describe('parseTopCardMeta', () => {
  test('reads the location and posting age from the line under the title', () => {
    expect(
      parseTopCardMeta(
        'Shillong, Meghalaya, India · Reposted 3 months ago · Over 100 people clicked apply',
      ),
    ).toEqual({
      locationText: 'Shillong, Meghalaya, India',
      postedAtText: 'Reposted 3 months ago',
    });
  });
});

describe('withoutExpandLabel', () => {
  test("drops the button's label from the end of the description", () => {
    expect(withoutExpandLabel('Email: hiring@heizen.work\n… more', '… more')).toBe(
      'Email: hiring@heizen.work',
    );
  });

  test('keeps a description that does not end with the label', () => {
    expect(withoutExpandLabel('Read more', '… more')).toBe('Read more');
  });
});

describe('linkedin job page properties', () => {
  test('the permalink uses the first all-digit currentJobId parameter and no look-alike', async () => {
    const digits = string(constantFrom('0', '1', '7', '9'), { minLength: 1, maxLength: 5 });
    const other = string(constantFrom('a', '1', '-', '%20'), { minLength: 1, maxLength: 4 });
    const param = record({
      name: constantFrom('currentJobId', 'xcurrentJobId', 'currentJobIdx', 'keywords', 'f_TPR'),
      value: oneOf(digits, other),
    });
    await forAll(array(param, { maxLength: 5 }), (params) => {
      const url = `https://www.linkedin.com/jobs/search-results/?${params
        .map(({ name, value }) => `${name}=${value}`)
        .join('&')}`;
      const jobId = new URL(url).searchParams
        .getAll('currentJobId')
        .find((value) => /^\d+$/.test(value));
      expect(linkedinJobUrl(url)).toBe(
        jobId === undefined ? url : `https://www.linkedin.com/jobs/view/${jobId}/`,
      );
    });
  });

  test('the expand label comes off the end exactly once, and nothing else does', async () => {
    const description = string(constantFrom('Build ', 'APIs', '.', '\n', ' ', 'more', '…'), {
      maxLength: 6,
    });
    const label = constantFrom('… more', '…more', 'more', 'See more');
    await forAll(record({ description, label }), ({ description, label }) => {
      expect(withoutExpandLabel(`${description}${label}`, label)).toBe(description.trim() || null);
      if (!description.endsWith(label)) {
        expect(withoutExpandLabel(description, label)).toBe(description);
      }
    });
  });
});
