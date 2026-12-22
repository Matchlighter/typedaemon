import type { StorageRow } from '@protocol';
import type { GallerySection } from '../gallery';
import { DELETE_KEY_CAVEAT, StorageKeyTable } from './StorageKeyTable';

const T = Date.now();
const row = (key: string, value: unknown, over: Partial<StorageRow> = {}): StorageRow =>
    ({ key, value, size: JSON.stringify(value).length, writtenAt: T - 9 * 60_000, internal: false, ...over });
const live = (rows: StorageRow[]) => ({ data: { path: '.typedaemon/shared_storage/presence.jkv', rows }, listStatus: 'live' as const });
const noop = async () => undefined;
const remove = { call: noop, will: <>Remove the key and its value from shared:presence.</>, wont: <>Tell hvac or lights. {DELETE_KEY_CAVEAT}</> };

export default {
    title: 'Storage key table',
    render: () => (
        <div style={{ display: 'grid', gap: 12 }}>
            <div className="card stor-card">
                <StorageKeyTable scope="gallery/keys" loadValue={noop} remove={remove} emptyHint="Values apps write to this store show up here."
                    source={live([row('home', ['ethan', 'sam']), row('zones', { ethan: { zone: 'home', since: '22:31' } }), row('_x', 1, { internal: true })])} />
            </div>
            <div className="card stor-card">
                <StorageKeyTable scope="gallery/empty" loadValue={noop} emptyHint="Values apps write to this store show up here." source={live([])} />
            </div>
            <div className="card stor-card">
                <StorageKeyTable scope="gallery/err" loadValue={noop} emptyHint="" source={{ listStatus: 'error', error: 'Unexpected token } in JSON' }} />
            </div>
        </div>
    ),
} satisfies GallerySection;
