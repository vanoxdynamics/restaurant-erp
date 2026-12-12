import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AccessBlockedError, ApiError, RealtimeChannelClient, RestaurantApiClient } from '../src/index';

const OWNER_ENDED = {
  error: {
    code: 'subscription_ended',
    message: 'Your subscription ended on 30 Jun 2027',
    details: { reason: 'expired', ended_at: '2027-06-30T18:30:00+00:00', support_contact: '+91 98000 00000' },
  },
};
const STAFF_SUSPENDED = {
  error: {
    code: 'organization_suspended',
    message: "This business's account is inactive. Please contact the owner.",
    details: { reason: 'inactive' },
  },
};
const READ_ONLY = {
  error: {
    code: 'subscription_inactive',
    message: 'The subscription is not active; this account is read-only',
    details: { subscription_status: 'past_due' },
  },
};
const ME = { id: 'u1', username: 'asha', full_name: 'Asha Rao', role: 'owner', is_active: true };

type Reply = { status: number; body: unknown };
const json = ({ status, body }: Reply) => new Response(JSON.stringify(body), { status });

function client(token?: string) {
  const onUnauthorized = vi.fn();
  const onAccessBlocked = vi.fn();
  const api = new RestaurantApiClient({ baseUrl: 'http://api.test', token, onUnauthorized, onAccessBlocked });
  return { api, onUnauthorized, onAccessBlocked };
}
const answer = (status: number, body: unknown) => {
  const fetch = vi.fn(async () => json({ status, body }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const failure = (promise: Promise<unknown>) => promise.then(() => expect.unreachable('should have failed'), (e: unknown) => e);

afterEach(() => vi.unstubAllGlobals());

describe('a locked business over REST', () => {
  test('the owner gets why, since when and whom to call', async () => {
    const { api, onAccessBlocked, onUnauthorized } = client('tok');
    answer(403, OWNER_ENDED);
    const error = (await failure(api.getBranches())) as AccessBlockedError;
    expect(error).toBeInstanceOf(AccessBlockedError);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 403,
      code: 'subscription_ended',
      message: 'Your subscription ended on 30 Jun 2027',
      reason: 'expired',
      endedAt: '2027-06-30T18:30:00+00:00',
      supportContact: '+91 98000 00000',
    });
    expect(onAccessBlocked).toHaveBeenCalledExactlyOnceWith(error);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  test('everyone else only learns that the account is inactive', async () => {
    const { api, onAccessBlocked } = client('tok');
    answer(403, STAFF_SUSPENDED);
    const error = (await failure(api.getBranches())) as AccessBlockedError;
    expect(error).toMatchObject({ code: 'organization_suspended', reason: 'inactive' });
    expect(error.endedAt).toBeUndefined();
    expect(error.supportContact).toBeUndefined();
    expect(onAccessBlocked).toHaveBeenCalledOnce();
  });

  test('null details (no end date, no support contact configured) read as absent', async () => {
    const { api } = client('tok');
    answer(403, { error: { ...OWNER_ENDED.error, details: { reason: null, ended_at: null, support_contact: null } } });
    const error = (await failure(api.getBranches())) as AccessBlockedError;
    expect(error).toMatchObject({ reason: 'inactive', endedAt: undefined, supportContact: undefined });
  });

  test.each([
    ['password sign-in', (api: RestaurantApiClient) => api.login('asha', 'pw')],
    ['PIN sign-in', (api: RestaurantApiClient) => api.pinLogin('b1', '1234', 'd1', 's1')],
    ['the roster', (api: RestaurantApiClient) => api.getSignInRoster('device')],
    ["the device's branch", (api: RestaurantApiClient) => api.getDeviceBranch('device')],
    ['the offline lease', (api: RestaurantApiClient) => api.getOfflineLease('device')],
  ])('%s reports the lock although nobody is signed in', async (_name, call) => {
    const { api, onAccessBlocked } = client();
    answer(403, STAFF_SUSPENDED);
    expect(await failure(call(api))).toBeInstanceOf(AccessBlockedError);
    expect(onAccessBlocked).toHaveBeenCalledOnce();
  });

  test('a late answer for a session that is gone does not lock the app again', async () => {
    const { api, onAccessBlocked } = client('old');
    let reply!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (reply = resolve))));
    const late = failure(api.getBranches());
    api.setToken('new');
    reply(json({ status: 403, body: STAFF_SUSPENDED }));
    expect(await late).toBeInstanceOf(AccessBlockedError);
    expect(onAccessBlocked).not.toHaveBeenCalled();
  });
});

describe('refusals that are not a lock keep working as before', () => {
  test('a read-only business (subscription_inactive) is an ordinary ApiError', async () => {
    const { api, onAccessBlocked } = client('tok');
    answer(403, READ_ONLY);
    const error = await failure(api.renameBranch('b1', 'New'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).not.toBeInstanceOf(AccessBlockedError);
    expect(error).toMatchObject({ status: 403, code: 'subscription_inactive', details: { subscription_status: 'past_due' } });
    expect(onAccessBlocked).not.toHaveBeenCalled();
  });

  test('a lease refused because the business is read-only is not a lock either', async () => {
    const { api, onAccessBlocked } = client();
    answer(403, { error: { code: 'offline_not_allowed', message: 'No', details: { reason: 'subscription_inactive' } } });
    expect(await failure(api.getOfflineLease('device'))).not.toBeInstanceOf(AccessBlockedError);
    expect(onAccessBlocked).not.toHaveBeenCalled();
  });

  test('a 401 still signs out', async () => {
    const { api, onAccessBlocked, onUnauthorized } = client('tok');
    answer(401, { error: { code: 'unauthorized', message: 'Session expired' } });
    expect(await failure(api.getBranches())).not.toBeInstanceOf(AccessBlockedError);
    expect(onUnauthorized).toHaveBeenCalledOnce();
    expect(onAccessBlocked).not.toHaveBeenCalled();
  });
});

describe('a locked business over the realtime stream', () => {
  class FakeSocket {
    static opened: FakeSocket[] = [];
    onmessage?: (e: { data: string }) => void;
    onclose?: (e: { code: number }) => void;
    onerror?: () => void;
    constructor(public url: string) {
      FakeSocket.opened.push(this);
    }
    close() {}
  }
  const last = () => FakeSocket.opened.at(-1)!;

  beforeEach(() => {
    FakeSocket.opened = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => vi.useRealTimers());

  const open = (status: number, body: unknown) => {
    const c = client('tok');
    answer(status, body);
    const events = vi.fn();
    new RealtimeChannelClient('ws://api.test', c.api).subscribe('orders', events);
    return { ...c, events };
  };
  const settle = () => vi.advanceTimersByTimeAsync(60_000);
  const revoke = () => {
    last().onmessage!({ data: JSON.stringify({ type: 'access.revoked', reason: 'inactive' }) });
    last().onclose!({ code: 4403 });
  };

  test('access.revoked reports the lock once, worded for the signed-in person, and stops reconnecting', async () => {
    const { onAccessBlocked, events } = open(403, OWNER_ENDED);
    revoke();
    await settle();
    expect(onAccessBlocked).toHaveBeenCalledOnce();
    expect(onAccessBlocked.mock.calls[0]![0]).toMatchObject({ code: 'subscription_ended', supportContact: '+91 98000 00000' });
    expect(events).toHaveBeenCalledWith({ type: 'access.revoked', reason: 'inactive' });
    expect(FakeSocket.opened).toHaveLength(1);
  });

  test('access.revoked reports the lock even when the session was revoked with it (a suspension)', async () => {
    const { onAccessBlocked } = open(401, { error: { code: 'unauthorized', message: 'Session expired' } });
    revoke();
    await settle();
    expect(onAccessBlocked).toHaveBeenCalledOnce();
    expect(onAccessBlocked.mock.calls[0]![0]).toBeInstanceOf(AccessBlockedError);
    expect(onAccessBlocked.mock.calls[0]![0]).toMatchObject({ reason: 'inactive' });
  });

  test('a handshake refused with 4403 reports the lock when the business is locked', async () => {
    const { onAccessBlocked } = open(403, STAFF_SUSPENDED);
    last().onclose!({ code: 4403 });
    await settle();
    expect(onAccessBlocked).toHaveBeenCalledOnce();
    expect(FakeSocket.opened).toHaveLength(1);
  });

  test('4403 for a branch or topic this person may not use is not a lock', async () => {
    const { onAccessBlocked } = open(200, ME);
    last().onclose!({ code: 4403 });
    await settle();
    expect(onAccessBlocked).not.toHaveBeenCalled();
    expect(FakeSocket.opened).toHaveLength(1);
  });

  test('an ordinary drop reconnects without asking', async () => {
    const { onAccessBlocked } = open(200, ME);
    last().onclose!({ code: 1006 });
    await settle();
    expect(FakeSocket.opened).toHaveLength(2);
    expect(onAccessBlocked).not.toHaveBeenCalled();
  });
});
