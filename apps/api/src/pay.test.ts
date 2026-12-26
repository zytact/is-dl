import { describe, expect, test } from 'vite-plus/test';
import { detectLocationConflict } from './location-conflict.ts';
import { classifyPay } from './pay.ts';
import { array, boolean, constantFrom, forAll, integer, map, record } from './property.ts';
import type { PayKind } from './types.ts';

function kind(description: string): PayKind {
  return classifyPay({ descriptionText: description, requirementsText: null }).kind;
}

describe('pay classification', () => {
  // Every string here was seen verbatim in a real LinkedIn scrape.
  const cases: Array<[PayKind, string]> = [
    ['unpaid', 'Stipend: Unpaid'],
    ['unpaid', 'Type: Unpaid'],
    ['unpaid', 'Compensation: Unpaid'],
    ['unpaid', 'This is an unpaid internship for students.'],
    ['unpaid', 'We are hiring for an unpaid internship role.'],
    ['token', 'Performance based stipend up-to 7500.00'],
    ['token', 'Performance-based stipend of up to ₹7,500'],
    ['paid', 'Stipend: ₹25,000/month for the duration.'],
    ['paid', 'Compensation is 240K INR/yr - 360K INR/yr depending on experience.'],
    ['paid', 'We offer a competitive stipend as compensation.'],
    ['paid', 'The paid internship will be for six months.'],
    ['unstated', 'Stipend: Unpaid / Paid'],
    ['unstated', 'Great learning opportunity with a fast growing team.'],
    ['unstated', 'You will work 8 hours a day across 5 days a week.'],
  ];

  for (const [expected, text] of cases) {
    test(`${expected}: ${text.slice(0, 45)}`, () => {
      expect(kind(text)).toBe(expected);
    });
  }

  test('a performance-based stipend above the ceiling is real pay', () => {
    expect(kind('Performance based stipend up-to 45,000 per month')).toBe('paid');
  });

  test('evidence is the snippet the decision came from', () => {
    const pay = classifyPay({
      descriptionText: 'About us. Stipend: Unpaid. Apply now.',
      requirementsText: null,
    });
    expect(pay.evidence).toBe('Stipend: Unpaid');
  });

  test('unstated carries no evidence', () => {
    expect(classifyPay({ descriptionText: 'Join our team.', requirementsText: null })).toEqual({
      kind: 'unstated',
      evidence: null,
      amount: null,
    });
  });

  // Pills seen verbatim on LinkedIn listings.
  const payPills = [
    '$18.75/hr - $22.25/hr',
    'Up to 10K INR/month',
    '1,500 EUR/month - 2,000 EUR/month',
    '30K GBP/yr',
  ];

  for (const payPill of payPills) {
    test(`a pay pill is pay the description need not repeat: ${payPill}`, () => {
      expect(
        classifyPay({
          pills: [payPill, 'Remote', 'Internship'],
          descriptionText: 'Join our team.',
          requirementsText: null,
        }),
      ).toEqual({ kind: 'paid', evidence: payPill, amount: null });
    });
  }

  test('pills without pay leave pay to the description', () => {
    expect(
      classifyPay({
        pills: ['Remote', 'Internship'],
        descriptionText: 'Stipend: Unpaid',
        requirementsText: null,
      }).kind,
    ).toBe('unpaid');
  });

  test('an amount that is not pay does not hide the pay after it', () => {
    const pay = classifyPay({
      descriptionText:
        'We raised $10M from great investors last year and are growing the engineering team quickly in Pune. Stipend: Rs 30,000/month.',
      requirementsText: null,
    });
    expect(pay.kind).toBe('paid');
    expect(pay.evidence).toContain('Rs 30,000/month');
  });

  test('amounts without pay wording stay unstated', () => {
    expect(kind('We raised $10M last year and serve customers worth $2,000 each.')).toBe(
      'unstated',
    );
  });

  test('hours and years do not read as rupees', () => {
    expect(kind('Stipend discussed later. Expect 40 hours a week and 2 years of growth.')).toBe(
      'unstated',
    );
  });
});

describe('location conflict', () => {
  test('remote tag plus an office mandate is reported with both claims', () => {
    const conflict = detectLocationConflict({
      jobType: 'Remote',
      locationText: 'Bengaluru, India',
      descriptionText: 'Location: Bengaluru, work from office, 5 days a week',
      requirementsText: null,
    });
    expect(conflict).toEqual({
      tagged: 'remote',
      claimed: { kind: 'onsite', evidence: 'work from office, 5 days a week' },
    });
  });

  test('an on-site tag is not a conflict', () => {
    expect(
      detectLocationConflict({
        jobType: 'On-site',
        locationText: 'Guwahati',
        descriptionText: 'Work from office every day.',
        requirementsText: null,
      }),
    ).toBeNull();
  });

  test('a genuinely remote listing reports nothing', () => {
    expect(
      detectLocationConflict({
        jobType: 'Remote',
        locationText: 'India',
        descriptionText: 'Fully distributed team, we use office software daily.',
        requirementsText: null,
      }),
    ).toBeNull();
  });
});

const payPill = map(
  record({
    amount: integer(1, 999),
    scale: constantFrom('', 'K', '.5K', 'M'),
    currency: constantFrom('₹', '$', '£', 'CA$', '€'),
    code: constantFrom('', ' GBP', ' USD', ' INR'),
    period: constantFrom('hr', 'month', 'yr'),
    range: boolean,
  }),
  ({ amount, scale, currency, code, period, range }) => {
    const figure = `${currency}${amount}${scale}${code}`;
    return `${range ? `${figure} - ` : ''}${figure}/${period}`;
  },
);

const otherPill = constantFrom(
  'Remote',
  'On-site',
  'Hybrid',
  'Full-time',
  'Internship',
  "I'm interested",
  'Easy Apply',
  '100+ applicants',
  '24/7 support',
);

const payProse = constantFrom(
  null,
  'This is an unpaid internship.',
  'Stipend: unpaid',
  'No stipend is offered.',
  'Salary: ₹40,000 per month.',
  'We ship TypeScript.',
);

describe('pay pill properties', () => {
  test('a pay pill makes a listing paid whatever the prose says', async () => {
    const listing = record({
      before: array(otherPill, { maxLength: 3 }),
      pay: payPill,
      after: array(otherPill, { maxLength: 3 }),
      prose: payProse,
    });
    await forAll(listing, ({ before, pay, after, prose }) => {
      expect(
        classifyPay({
          pills: [...before, pay, ...after],
          descriptionText: prose,
          requirementsText: null,
        }),
      ).toEqual({ kind: 'paid', evidence: pay, amount: null });
    });
  });

  test('pills that are not pay leave the verdict to the prose', async () => {
    const listing = record({ pills: array(otherPill, { maxLength: 5 }), prose: payProse });
    await forAll(listing, ({ pills, prose }) => {
      expect(classifyPay({ pills, descriptionText: prose, requirementsText: null })).toEqual(
        classifyPay({ descriptionText: prose, requirementsText: null }),
      );
    });
  });
});
