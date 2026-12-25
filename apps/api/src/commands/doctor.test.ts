import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { doctorCommand } from './doctor.ts';
import { tempCliBase } from './temp-cli-base.ts';

const machine = vi.hoisted(() => ({
  whichSync: vi.fn(),
  chromiumExecutable: vi.fn(),
  storedLogin: vi.fn(),
}));

vi.mock('../which.ts', () => ({ whichSync: machine.whichSync }));
vi.mock('../linkedin/browser.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../linkedin/browser.ts')>()),
  chromiumExecutable: machine.chromiumExecutable,
  storedLogin: machine.storedLogin,
}));

async function doctor() {
  const base = await tempCliBase('doctor');
  await doctorCommand(base, ['--json']);
}

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  machine.whichSync.mockImplementation((command: string) => `/bin/${command}`);
  machine.chromiumExecutable.mockResolvedValue('/bin/chromium');
  machine.storedLogin.mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('a healthy machine passes', async () => {
  await expect(doctor()).resolves.toBeUndefined();
});

test.each(['tectonic', 'pdftotext'])('a missing %s is a dependency problem', async (missing) => {
  machine.whichSync.mockImplementation((command: string) =>
    command === missing ? null : `/bin/${command}`,
  );
  await expect(doctor()).rejects.toMatchObject({ code: 'DEPENDENCY' });
});

test('a missing Chromium is a dependency problem', async () => {
  machine.chromiumExecutable.mockResolvedValue(null);
  await expect(doctor()).rejects.toMatchObject({ code: 'DEPENDENCY' });
});

test('an old Node is a dependency problem', async () => {
  vi.spyOn(process, 'versions', 'get').mockReturnValue({ ...process.versions, node: '22.0.0' });
  await expect(doctor()).rejects.toMatchObject({ code: 'DEPENDENCY' });
});

test('a missing login alone is an auth problem', async () => {
  machine.storedLogin.mockResolvedValue(false);
  await expect(doctor()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
});

test('a missing login and a missing dependency report the dependency', async () => {
  machine.storedLogin.mockResolvedValue(false);
  machine.whichSync.mockImplementation((command: string) =>
    command === 'pdftotext' ? null : `/bin/${command}`,
  );
  await expect(doctor()).rejects.toMatchObject({ code: 'DEPENDENCY' });
});
