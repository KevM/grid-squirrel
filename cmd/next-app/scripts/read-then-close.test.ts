import { EventEmitter } from 'node:events';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ pool: undefined as unknown }));
vi.mock('../src/lib/db', () => ({ get pool() { return db.pool; } }));
import { readThenClose } from './read-then-close';

class FakeClient extends EventEmitter {
    ended = false;
    dropOnConnect = false;
    connect(done: () => void) {
        done();
        // The server can accept and drop a connection in one packet, before the script holds the client.
        if (this.dropOnConnect) this.emit('error', dropped());
    }
    end(done?: () => void) { this.ended = true; done?.(); }
    ref() {}
    unref() {}
}

let client: FakeClient;
const appLogger = vi.fn();

beforeEach(() => {
    client = new FakeClient();
    const Client = function () { return client; };
    const pool = new Pool({ Client } as unknown as ConstructorParameters<typeof Pool>[0]);
    pool.on('error', appLogger);
    db.pool = pool;
});
afterEach(() => { vi.clearAllMocks(); });

const dropped = () => Object.assign(new Error('private-host'), { client: 'secret' });

it('closes the connection and never reports a drop, during the read or after it', async () => {
    expect(await readThenClose(async () => {
        client.emit('error', dropped());
        return 'rows';
    })).toBe('rows');
    expect(client.ended).toBe(true);
    client.emit('error', dropped());
    (db.pool as Pool).emit('error', dropped(), client as never);
    expect(appLogger).not.toHaveBeenCalled();
});

it('never reports a drop that arrives with the connection', async () => {
    client.dropOnConnect = true;
    await expect(readThenClose(async () => { throw new TypeError('failed'); })).rejects.toThrow(TypeError);
    expect(client.ended).toBe(true);
    expect(appLogger).not.toHaveBeenCalled();
});

it('closes the connection and rejects when the read fails', async () => {
    await expect(readThenClose(async () => { throw new TypeError('failed'); })).rejects.toThrow(TypeError);
    expect(client.ended).toBe(true);
    expect((db.pool as Pool).ended).toBe(true);
});
