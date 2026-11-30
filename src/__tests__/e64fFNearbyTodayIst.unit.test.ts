/**
 * E64 final gaps · item f (time-of-day search): GET /matches/nearby's "today" ended at the HOST's midnight
 * (endOfToday.setHours(23, 59, 59, 999)). The server runs in UTC (Render), so "today" ran to 05:29 IST tomorrow:
 * between 00:00 and 05:30 IST today's matches were listed under "this week", and all day long tomorrow's matches
 * before 05:30 IST were listed under "today". Now it's the IST calendar day, whatever the host's time zone.
 * The host is made a UTC one here (a Date whose local hours are UTC's), so this runs the same on any machine.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), activeSportIds: jest.fn(async () => null) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { getNearbyMatches } from '../controllers/features.controller';

const RealDate = Date;
/** The clock at `iso`, on a host whose local time zone is UTC (local getters / setters = the UTC ones). */
function utcHostAt(iso: string) {
  const now = RealDate.parse(iso);
  class UtcHostDate extends RealDate {
    constructor(...a: unknown[]) { super(...((a.length ? a : [now]) as [number])); }
    static now() { return now; }
    setHours(h: number, m?: number, s?: number, ms?: number) { return this.setUTCHours(h, m ?? this.getUTCMinutes(), s ?? this.getUTCSeconds(), ms ?? this.getUTCMilliseconds()); }
    getHours() { return this.getUTCHours(); }
    getDate() { return this.getUTCDate(); }
    getMonth() { return this.getUTCMonth(); }
    getFullYear() { return this.getUTCFullYear(); }
    getTimezoneOffset() { return 0; }
  }
  (globalThis as { Date: DateConstructor }).Date = UtcHostDate as unknown as DateConstructor;
}
afterEach(() => { (globalThis as { Date: DateConstructor }).Date = RealDate; });

const PUNE = '11111111-1111-4111-8111-111111111111';
const m = (id: string, at: string) => ({ id, sport_id: 'sp', city_id: PUNE, status: 'scheduled', scheduled_at: at, voided_at: null });
const nearby = async () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await getNearbyMatches({ userId: 'me', query: {} } as any, r);
  expect(r.statusCode).toBe(200);
  return { today: r.body.today.map((x: { id: string }) => x.id), thisWeek: r.body.thisWeek.map((x: { id: string }) => x.id) };
};

test('00:15 IST on 2 Dec (18:45 UTC on 1 Dec): a 10:00 IST match that day is today; 01:30 IST on 3 Dec is this week', async () => {
  utcHostAt('2026-12-01T18:45:00Z');
  db = fakeDb({ users: [{ id: 'me', city_id: PUNE }], matches: [m('ist-today-10am', '2026-12-02T04:30:00Z'), m('ist-tomorrow-0130', '2026-12-02T20:00:00Z')] });
  expect(await nearby()).toEqual({ today: ['ist-today-10am'], thisWeek: ['ist-tomorrow-0130'] });
});

test('17:30 IST on 1 Dec (12:00 UTC): 23:00 IST tonight is today; 01:30 IST tomorrow (20:00 UTC today) is not', async () => {
  utcHostAt('2026-12-01T12:00:00Z');
  db = fakeDb({ users: [{ id: 'me', city_id: PUNE }], matches: [m('ist-tonight-11pm', '2026-12-01T17:30:00Z'), m('ist-tomorrow-0130', '2026-12-01T20:00:00Z')] });
  expect(await nearby()).toEqual({ today: ['ist-tonight-11pm'], thisWeek: ['ist-tomorrow-0130'] });
});
