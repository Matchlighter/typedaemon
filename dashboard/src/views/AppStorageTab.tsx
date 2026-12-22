import { store, with_meta_components } from '@matchlighter/meta_components';
import { observer } from 'mobx-react';
import { Component } from 'react';
import { app } from '../app';
import { DELETE_KEY_CAVEAT, StorageKeyTable } from '../components/StorageKeyTable';
import { storageHref } from '../hrefs';
import { TopicStore } from '../stores/topic_store';

/**
 * App detail "Storage" tab. Subscribed for as long as the tab is shown. Every row's JSON viewer is scoped to
 * `storage/<app>/<key>` in the shared (persisted) open state, so open nodes survive deltas, restarts and reloads.
 */
@with_meta_components
@observer
export class AppStorageTab extends Component<{ appId: string }> {
    @store storage = new TopicStore(app.connection, 'appStorage', { id: this.props.appId });

    render() {
        const { appId } = this.props;
        const path = this.storage.data?.path;
        return (
            <section className="stor card stor-card">
                <StorageKeyTable
                    source={this.storage}
                    scope={appStorageScope(appId)}
                    loadValue={key => app.connection.call('storage.value', { app: appId, key })}
                    remove={{
                        call: key => app.connection.call('storage.delete', { app: appId, key }),
                        will: <>Remove the key and its value from this app's stored data.</>,
                        wont: <>Tell the running app. {DELETE_KEY_CAVEAT}</>,
                    }}
                    emptyHint="Values the app persists (e.g. with @persistent properties) show up here as it writes them."
                    barEnd={(
                        <span className="stor-meta note">
                            {path && <>Store: <code className="stor-path mono">{path}</code></>}
                            <a className="stor-open" href={storageHref('app', appId)}>Open in Storage</a>
                        </span>
                    )}
                />
            </section>
        );
    }
}

/** JSON open state scope of an app's store, shared by every view of it */
export const appStorageScope = (appId: string) => `storage/${appId}`;
