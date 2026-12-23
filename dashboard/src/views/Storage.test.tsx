// @vitest-environment happy-dom
import type { ServerMessage, StorageRow, StoreSummaryRow } from '@protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubDialog } from '../test/dialog';
import { FakeSocket } from '../test/fake_socket';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
stubDialog();

const sock = vi.hoisted(() => ({ current: null as any, connection: null as any }));
vi.mock('../app', () => ({ app: { get connection() { return sock.connection } } }));

const store = (over: Partial<StoreSummaryRow> & Pick<StoreSummaryRow, 'kind' | 'id'>): StoreSummaryRow =>
    ({ key: `${over.kind}:${over.id}`, name: over.id, path: `.typedaemon/${over.id}.jkv`, keys: 0, internalKeys: 0, bytes: 0, ...over });
const row = (key: string, over: Partial<StorageRow> = {}): StorageRow => ({ key, value: 1, size: 1, writtenAt: Date.now() - 60_000, internal: false, ...over });

const STORES = [
    store({ kind: 'app', id: 'lights', name: 'Lights', state: 'started', keys: 0 }),
    store({ kind: 'app', id: 'hvac', name: 'HVAC', state: 'dead', keys: 2, bytes: 2048, lastWriteAt: Date.now() - 120_000 }),
    store({ kind: 'app', id: 'old', state: 'stopped', orphan: true, keys: 1, bytes: 9 }),
    store({ kind: 'app', id: 'bad', state: 'stopped', error: 'Unexpected token' }),
    store({ kind: 'shared', id: 'presence', keys: 3, bytes: 30, loaded: true, usedBy: ['hvac', 'lights'] }),
    store({ kind: 'shared', id: 'house_mode', keys: 1, bytes: 8, loaded: false, usedBy: [] }),
];

let host: HTMLElement, root: Root;
const serverSend = (m: ServerMessage) => act(() => { sock.current.onmessage({ data: JSON.stringify(m) }) });
const sent = () => sock.current.sent as any[];
const subOf = (topic: string) => sent().filter(m => m.type === 'subscribe' && m.topic === topic).at(-1);
const listRows = () => [...host.querySelectorAll('[data-store]')] as HTMLElement[];
const listed = () => listRows().map(r => r.getAttribute('data-store'));
const button = (re: RegExp, within: ParentNode = host) => [...within.querySelectorAll('button')].find(b => re.test(b.textContent! + (b.getAttribute('aria-label') ?? ''))) as HTMLButtonElement;
const click = (el: Element) => act(() => { (el as HTMLElement).click() });
const detail = () => host.querySelector('[aria-label="Store detail"]') as HTMLElement;

async function mount(kind?: string, id?: string, stores = STORES) {
    const { Storage } = await import('./Storage');
    await act(async () => { root.render(<Storage kind={kind} id={id} />) });
    act(() => sock.current.open());
    await serverSend({ type: 'snapshot', id: subOf('stores').id, data: { rows: stores } });
}

beforeEach(async () => {
    const { ConnectionStore } = await import('../stores/connection_store');
    sock.connection = new ConnectionStore({ url: 'ws://x/ws', createSocket: () => (sock.current = new FakeSocket()) });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Storage view', () => {
    it('lists app stores then shared stores, each by name, with counts, size and who uses them', async () => {
        await mount();
        expect(listed()).toEqual(['app:bad', 'app:hvac', 'app:old', 'shared:house_mode', 'shared:presence']);
        const r = (key: string) => listRows().find(e => e.getAttribute('data-store') === key)!.textContent;
        expect(r('app:hvac')).toContain('HVAC');
        expect(r('app:hvac')).toContain('2 keys');
        expect(r('app:hvac')).toContain('2.0 KB');
        expect(r('app:old')).toContain('orphan');
        expect(r('shared:presence')).toContain('shared:presence');
        expect(r('shared:presence')).toContain('3 keys, used by hvac, lights');
        expect(r('shared:house_mode')).toContain('1 key, not loaded');
        expect([...host.querySelectorAll('.storep-group')].map(g => g.textContent)).toEqual(['App stores3', 'Shared stores2']);
    });

    it('flags a store whose file is unreadable, and shows the read error when selected', async () => {
        await mount('app', 'bad');
        expect(listRows()[0].querySelector('[aria-label="Unreadable store file"]')).toBeTruthy();
        expect(detail().querySelector('[role="alert"]')!.textContent).toContain('Unexpected token');
    });

    it('opens the first store with keys when nothing is selected', async () => {
        await mount();
        expect(host.querySelector('[aria-current="true"]')!.getAttribute('data-store')).toBe('app:hvac');
        expect(subOf('appStorage')).toMatchObject({ params: { id: 'hvac' } });
        expect(detail().querySelector('h2')!.textContent).toBe('HVAC');
        expect(detail().textContent).toContain('dead');
        expect(detail().textContent).toContain('2 keys, 2.0 KB, last write 2 min ago. Read from the file; the app is not running.');
        expect(detail().querySelector('a[href="#/apps/hvac"]')!.textContent).toBe('Open app');
        expect(detail().textContent).toContain('.typedaemon/hvac.jkv');
    });

    it('filters stores by name', async () => {
        await mount();
        const input = host.querySelector('input[aria-label="Filter stores"]') as HTMLInputElement;
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'HO');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(listed()).toEqual(['shared:house_mode']);
    });

    it('the internal keys toggle lists stores with only internal keys, and the internal keys of the open one', async () => {
        await mount('app', 'hvac', [...STORES, store({ kind: 'app', id: 'sys', internalKeys: 2 })]);
        await serverSend({ type: 'snapshot', id: subOf('appStorage').id, data: { path: 'p', rows: [row('mode'), row('_x', { internal: true })] } });
        const keys = () => [...detail().querySelectorAll('.skey-key')].map(k => k.textContent);
        expect(listed()).not.toContain('app:sys');
        expect(keys()).toEqual(['mode']);
        const toggles = host.querySelectorAll('input[type="checkbox"]');
        expect(toggles).toHaveLength(1);
        expect(toggles[0].parentElement!.textContent).toBe('Show internal keys (2)');
        click(toggles[0]);
        expect(listed()).toContain('app:sys');
        expect(listRows().find(r => r.dataset.store === 'app:sys')!.textContent).toContain('2 internal keys');
        expect(keys().sort()).toEqual(['_x', 'mode']);
    });

    it('says when there are no shared stores', async () => {
        await mount(undefined, undefined, [STORES[0]]);
        expect(listed()).toEqual([]);
        expect(host.textContent).toContain('No app has stored anything yet.');
        expect(host.textContent).toContain('No shared stores yet. Apps create one with persistence.shared or load_namespace().');
    });

    it('says when a selected app store has no keys', async () => {
        await mount('app', 'lights');
        expect(listed()).toContain('app:lights');
        await serverSend({ type: 'snapshot', id: subOf('appStorage').id, data: { path: 'p', rows: [] } });
        expect(detail().textContent).toContain('No stored keys.');
    });

    it('says so for an unknown store', async () => {
        await mount('shared', 'gone');
        expect(host.textContent).toContain('No such store: shared:gone');
    });

    describe('a shared store', () => {
        async function open() {
            await mount('shared', 'presence');
            expect(subOf('sharedStorage')).toMatchObject({ params: { name: 'presence' } });
            await serverSend({ type: 'snapshot', id: subOf('sharedStorage').id, data: { path: 'p', rows: [row('home', { value: ['a'] }), row('_x', { internal: true })] } });
        }

        it('shows its keys, loaded badge and users', async () => {
            await open();
            expect(detail().querySelector('h2')!.textContent).toBe('shared:presence');
            expect(detail().textContent).toContain('loaded');
            expect(detail().textContent).toContain('used this run by hvac, lights');
            expect(detail().querySelector('.skey-key')!.textContent).toBe('home');
        });

        it('fetches lazy values through sharedStorage.value', async () => {
            await mount('shared', 'presence');
            await serverSend({ type: 'snapshot', id: subOf('sharedStorage').id, data: { path: 'p', rows: [row('big', { value: undefined, size: 90_000, lazy: { kind: 'array', count: 1, size: 90_000 } })] } });
            click(button(/Expand/, detail()));
            expect(sent().at(-1)).toMatchObject({ type: 'call', action: 'sharedStorage.value', params: { store: 'presence', key: 'big' } });
        });

        it('deletes a key after a confirmation naming every app that has it loaded', async () => {
            await open();
            click(button(/Delete home/, detail()));
            const dialog = host.querySelector('dialog')!;
            expect(dialog.textContent).toContain('Delete key home?');
            expect(dialog.textContent).toContain('Remove the key and its value from shared:presence.');
            expect(dialog.textContent).toContain('Tell hvac or lights. A running app keeps its in-memory value until it writes the key again or restarts.');
            click(button(/Delete key/, dialog));
            expect(sent().at(-1)).toMatchObject({ type: 'call', action: 'sharedStorage.delete', params: { store: 'presence', key: 'home' } });
        });

        it('says not loaded for a store only on disk', async () => {
            await mount('shared', 'house_mode');
            expect(detail().textContent).toContain('not loaded');
            expect(detail().textContent).toContain('no app has loaded it since the last restart');
        });
    });
});
