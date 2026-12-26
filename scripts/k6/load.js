// k6 load script for the SAFETY360 API (works against the Laravel API and the Nest API: same routes, same cookie flow).
//   k6 run -e BASE_URL=http://127.0.0.1:8014 -e EMAIL=owner@example.test -e PASSWORD=... scripts/k6/load.js
// Use ONLY a throwaway database. Never production, never the Laravel dev database. See scripts/k6/README.md.
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

const BASE = (__ENV.BASE_URL || 'http://127.0.0.1:8014').replace(/\/$/, '');
const EMAIL = __ENV.EMAIL;
const PASSWORD = __ENV.PASSWORD;
const WRITES = __ENV.WRITES !== '0'; // WRITES=0: read-only run
const VUS = Number(__ENV.VUS || 10);
const DURATION = __ENV.DURATION || '1m';

export const options = {
  scenarios: {
    mixed: { executor: 'constant-vus', vus: VUS, duration: DURATION },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:read}': ['p(95)<800'],
    'http_req_duration{kind:write}': ['p(95)<1500'],
    checks: ['rate>0.99'],
    replay_wrong: ['count==0'],
  },
};

const replayWrong = new Counter('replay_wrong');
const loginTime = new Trend('login_ms', true);

const READS = [
  '/api/v1/me',
  '/api/v1/dashboard/summary',
  '/api/v1/dashboard/charts/technical',
  '/api/v1/dashboard/charts/safety',
  '/api/v1/tech-activities?per_page=25',
  '/api/v1/workers?per_page=25',
  '/api/v1/equipment?per_page=25',
  '/api/v1/incidents?per_page=25',
  '/api/v1/inspections?per_page=25',
  '/api/v1/ppe-issues?per_page=25',
];

const xsrf = () => {
  const jar = http.cookieJar(BASE);
  const c = jar.cookiesForURL(BASE + '/')['XSRF-TOKEN'];
  return c ? decodeURIComponent(c[0]) : '';
};

const headers = (extra = {}) => ({
  headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-XSRF-TOKEN': xsrf(), ...extra },
});

/** Runs once per VU (cookie jars are per VU): csrf cookie, then login. */
function signIn() {
  http.get(`${BASE}/sanctum/csrf-cookie`, { headers: { Accept: 'application/json' } });
  const res = http.post(`${BASE}/login`, JSON.stringify({ email: EMAIL, password: PASSWORD }), headers());
  loginTime.add(res.timings.duration);
  return check(res, { 'login 200': (r) => r.status === 200 });
}

/** Ids the write body needs, read once by the first VU through setup(). */
export function setup() {
  if (!EMAIL || !PASSWORD) throw new Error('Set EMAIL and PASSWORD (-e EMAIL=... -e PASSWORD=...)');
  if (!signIn()) throw new Error('setup login failed');
  const first = (path) => {
    const r = http.get(`${BASE}${path}`, headers());
    const rows = r.status === 200 ? r.json('data') : [];
    return rows && rows.length > 0 ? rows[0].id : null;
  };
  return { areaId: first('/api/v1/areas'), typeId: first('/api/v1/incident-types') };
}

let signedIn = false;

export default function (data) {
  if (!signedIn) {
    signedIn = signIn();
    if (!signedIn) {
      sleep(2);
      return;
    }
  }

  group('read', () => {
    for (const path of READS) {
      const res = http.get(`${BASE}${path}`, { ...headers(), tags: { kind: 'read', name: path.split('?')[0] } });
      check(res, { [`${path.split('?')[0]} 200`]: (r) => r.status === 200 });
    }
  });

  // A few idempotent writes: create an incident once; the same key sent again must replay the first answer, not create a second one.
  if (WRITES && data.areaId && data.typeId && Math.random() < 0.2) {
    group('idempotent write', () => {
      const key = uuidv4();
      const body = JSON.stringify({
        area_id: data.areaId,
        date: '2026-08-10',
        time: '09:30',
        incident_type_id: data.typeId,
        severity: 'Minor',
        location: 'k6 load test',
        description: 'k6 load test incident',
        immediate_action: 'none',
        lost_workdays: 0,
        worker_ids: [],
      });
      const params = { ...headers({ 'Idempotency-Key': key }), tags: { kind: 'write', name: 'POST incidents' } };
      const first = http.post(`${BASE}/api/v1/incidents`, body, params);
      const ok = check(first, { 'incident created 201': (r) => r.status === 201 });
      if (!ok) return;
      const again = http.post(`${BASE}/api/v1/incidents`, body, params);
      const same = again.status === 201 && again.body === first.body;
      check(again, { 'replay returns the first answer': () => same });
      // Nest marks a replay with a header; the Laravel Idempotent middleware does too
      if (!same || String(again.headers['Idempotent-Replayed']) !== 'true') replayWrong.add(1);
    });
  }

  sleep(1);
}
