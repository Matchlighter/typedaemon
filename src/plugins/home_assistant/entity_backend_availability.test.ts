import { HomeAssistantPlugin } from './plugin';

describe('HomeAssistantPlugin.entityBackendAvailability', () => {
    afterEach(() => { vi.useRealTimers(); });

    it("fails with a clear error when HA's config never loads", async () => {
        vi.useFakeTimers();
        const plugin = { _synced_store: {} };
        const result = HomeAssistantPlugin.prototype.entityBackendAvailability.call(plugin);
        const check = expect(result).rejects.toThrow(/config didn't load within 30s.*`entities` option/);
        await vi.advanceTimersByTimeAsync(30_000);
        await check;
    });
});
