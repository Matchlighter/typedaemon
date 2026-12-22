import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../hypervisor/logging', () => ({ logMessage: vi.fn() }));

import { PersistentStorage } from '../hypervisor/persistent_storage';
import { storeFileSummaries, storeSummary } from './store_summary';

const NOW = { min_time_to_disk: 0, max_time_to_disk: 0 };

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-store-summary-')) });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function seed(file: string, values: Record<string, unknown>) {
    const s = new PersistentStorage(file);
    for (const [k, v] of Object.entries(values)) s.setValue(k, v, NOW);
    await s.dispose();
}

describe('storeSummary', () => {
    it('counts user keys and their bytes; internal keys are only counted', async () => {
        const s = new PersistentStorage(path.join(dir, 'x.jkv'));
        s.setValue('a', 'hi', NOW);
        s.setValue('b', [1, 2], NOW);
        s.setValue('_destroyers', { big: 'x'.repeat(100) }, NOW);
        const sum = storeSummary(s);
        expect(sum).toMatchObject({ keys: 2, internalKeys: 1, bytes: 4 + 5 });
        expect(sum.lastWriteAt).toBe(Math.max(s.keyInfo('a').at, s.keyInfo('b').at));
        await s.dispose();
    });

    it('dates keys not written this run with the fallback; none without one', async () => {
        const file = path.join(dir, 'x.jkv');
        await seed(file, { a: 1 });
        const s = new PersistentStorage(file);
        await s.load();
        expect(storeSummary(s)).toEqual({ keys: 1, internalKeys: 0, bytes: 1 });
        expect(storeSummary(s, 1234).lastWriteAt).toBe(1234);
    });
});

describe('storeFileSummaries', () => {
    it('reads a file once per version', async () => {
        const file = path.join(dir, 'x.jkv');
        await seed(file, { a: 1 });
        const read = storeFileSummaries();
        const load = vi.spyOn(PersistentStorage.prototype, 'load');
        expect(await read(file)).toEqual({ keys: 1, internalKeys: 0, bytes: 1, lastWriteAt: fs.statSync(file).mtimeMs });
        await read(file);
        expect(load).toHaveBeenCalledTimes(1);
        fs.appendFileSync(file, 'MRG {"b":22}\n');
        expect((await read(file)).keys).toBe(2);
        expect(load).toHaveBeenCalledTimes(2);
        load.mockRestore();
    });

    it('a missing file is an empty store', async () => {
        expect(await storeFileSummaries()(path.join(dir, 'none.jkv'))).toEqual({ keys: 0, internalKeys: 0, bytes: 0 });
    });

    it('rejects with the read error of an unreadable file', async () => {
        const file = path.join(dir, 'bad.jkv');
        fs.writeFileSync(file, 'MRG {not json\nMRG {"a":1}\n');
        await expect(storeFileSummaries()(file)).rejects.toThrow();
    });
});
