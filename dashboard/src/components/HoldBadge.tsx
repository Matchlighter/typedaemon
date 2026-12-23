import type { AppRow } from '@protocol';
import { StateBadge } from './StateBadge';

/** Marks an app whose restarts are held, and whether it changed meanwhile */
export function HoldBadge({ row }: { row: AppRow }) {
    if (!row.held) return null;
    const title = `${row.held === 'all' ? 'All apps are held' : 'Held'}: source and config changes don't restart it until resumed`;
    return <span className="hold-badge" title={title}><StateBadge kind="hold" state={row.heldRestart ? 'changed' : 'held'} /></span>;
}
