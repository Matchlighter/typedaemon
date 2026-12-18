import type { ServerMessage } from '@protocol';
import type { SocketLike } from '../stores/connection_store';

/** In-memory `SocketLike` for tests: records what the client sent (parsed) and plays the server's side */
export class FakeSocket implements SocketLike {
    sent: any[] = [];
    onclose: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;

    send(raw: string) { this.sent.push(JSON.parse(raw)); }
    close() { this.onclose?.(); }

    /** Connection reached TypeDaemon: it greets the client, as a real server does on every connection */
    open() { this.serverSend({ type: 'hello' }); }
    serverSend(m: ServerMessage) { this.onmessage?.({ data: JSON.stringify(m) }); }
    serverDrop() { this.onclose?.(); }
}
