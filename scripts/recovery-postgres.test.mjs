// Offline fixture only. No target, archive or responder configuration is accepted.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';

function check(condition, label) {
  if (!condition) throw new Error(label);
}

// Independent in-memory mailboxes. Delivery never transfers responsibility.
function handoff(event, sinks) {
  // Each sink returns its receipt at the simulated acknowledgement deadline.
  let owner = 'intake';
  for (const route of ['primary', 'backup', 'release']) {
    const receipt = sinks[route](event);
    if (receipt?.event === event && receipt.acceptedBy === route) {
      owner = route;
      break;
    }
  }
  return owner;
}

function localRoutes() {
  const failed = [], unanswered = [], accepted = [];
  const routes = {
    primary(event) {
      failed.push(event);
      return null;
    },
    backup(event) {
      unanswered.push(event);
      return { event };
    },
    release(event) {
      accepted.push(event);
      return { event, acceptedBy: 'release' };
    },
  };
  return { routes, failed, unanswered, accepted };
}

test('missing, stale or misdirected receipts leave the case assigned to intake', () => {
  const { routes } = localRoutes();
  for (
    const receipt of [null, { event: 'warning', acceptedBy: 'release' }, {
      event: 'clear',
      acceptedBy: 'backup',
    }]
  ) {
    routes.release = () => receipt;
    check(handoff('clear', routes) === 'intake', 'premature transfer');
  }
});

test('backup acknowledgement stops escalation', () => {
  const { routes, accepted } = localRoutes();
  routes.backup = (event) => ({ event, acceptedBy: 'backup' });
  check(handoff('warning', routes) === 'backup' && !accepted.length, 'wrong responder');
});

// A private synthetic ticket retains its original receipt during escalation.
function supportCase(received) {
  const ticket = { received, owner: 'intake', verified: false, replies: [] };
  return {
    ticket,
    assign(routes) {
      ticket.owner = handoff('deletion-review', routes);
    },
    reply(confirmed) {
      if (ticket.owner === 'intake' || !confirmed || !ticket.verified) return false;
      ticket.replies.push('deletion-confirmed');
      return true;
    },
  };
}

test('support retains an unanswered deletion case and withholds premature replies', () => {
  const support = supportCase(10);
  const mail = localRoutes();
  support.assign({ ...mail.routes, release: () => null });
  check(support.ticket.owner === 'intake' && !support.reply(true), 'lost assignment');
  support.assign(mail.routes);
  check(support.ticket.received === 10 && support.ticket.owner === 'release', 'handoff');
  check(!support.reply(true), 'unverified requester');
  support.ticket.verified = true;
  check(!support.reply(false) && !support.ticket.replies.length, 'unconfirmed deletion');
  check(support.reply(true) && support.ticket.replies.length === 1, 'missing reply');
});

function cluster(dir, name) {
  const data = dir + '/' + name;
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    LC_ALL: 'C',
    PGPASSFILE: '/dev/null',
    PGHOST: dir,
    PGUSER: 'operator',
    PGDATABASE: 'postgres',
  };
  function run(program, args, input) {
    try {
      return execFileSync(program, args, {
        cwd: dir,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    } catch {
      throw new Error(name + ' failed at ' + program);
    }
  }
  const sql = (input) => run('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1'], input);
  const ctl = (action) => run('pg_ctl', ['-D', data, '-w', '-l', data + '/log', action]);
  return {
    start() {
      run('initdb', [
        '-D',
        data,
        '-U',
        'operator',
        '--auth-local=trust',
        '--auth-host=reject',
        '-c',
        'listen_addresses=',
        '-c',
        'unix_socket_directories=' + dir,
        '-c',
        'track_commit_timestamp=on',
      ]);
      ctl('start');
    },
    restart() {
      ctl('start');
    },
    stop() {
      ctl('stop');
    },
    verify() {
      check(
        sql(`select current_setting('data_directory') = '${data}'
        and current_setting('listen_addresses') = '' and inet_server_addr() is null`) === 't',
        'isolation check',
      );
    },
    dump() {
      run('pg_dump', ['-w', '-Fc', '-f', 'fixture.dump', 'postgres']);
    },
    restore() {
      run('pg_restore', ['-w', '-1', '-d', 'postgres', 'fixture.dump']);
    },
    sql,
  };
}

const seed = `
  begin;
  create role reader nologin;
  create table people(id text primary key);
  create table access_path(person text references people on delete cascade, kind text,
    primary key(person,kind));
  insert into people values ('former'),('member'),('owner');
  insert into access_path select id, kind from people cross join
    unnest(array['login','grant','membership']) kind;
  create table history(id serial primary key, energy int);
  insert into history(energy) values (7),(11);
  alter table history enable row level security;
  grant select on history, access_path to reader;
  create policy home on history for select to reader using (
    exists(select from access_path where person=current_setting('mock.person') and kind='membership')
    and exists(select from access_path where person=current_setting('mock.person')
      and kind=current_setting('mock.method')));
  create table settings(reserve int, rate int, paused boolean[]);
  insert into settings values (80,12,array[true,false,true,false,true,false,true]);
  create table work(id text primary key, kind text, due int, outcome text);
  insert into work values ('reserve','uncertain',0),('rate','pending',0),
    ('scheduled','job',10),('lease','job',20),('retry','job',30);
  commit;`;

// Separate through-freeze journal. Capture later work before retiring anything.
const changes = [
  "delete from people where id='former'",
  "delete from access_path where person='member' and kind='grant'",
  "delete from access_path where person='member' and kind='login'",
  "delete from access_path where person='member' and kind='membership'",
  "insert into work values ('later','sent',5),('callback','job',15)",
  'update settings set reserve=65, rate=15, paused[2]=true',
];

function visible(sql, person, method) {
  return sql(`set role reader; set mock.person='${person}'; set mock.method='${method}';
    select count(*) from history`);
}

const inventory = `select json_build_array(
  (select json_agg(p order by id) from people p),
  (select json_agg(a order by person,kind) from access_path a),
  (select json_agg(w order by id) from work w),
  (select json_agg(s) from settings s),
  (select json_agg(h order by id) from history h))`;

const decisions = [
  ['reserve', 'already-applied'],
  ['rate', 'superseded'],
  ['later', 'cancelled'],
  ['scheduled', 'cancelled'],
  ['lease', 'completed'],
  ['retry', 'superseded'],
  ['callback', 'cancelled'],
];

function verifyRetirement(sql) {
  const rows = JSON.parse(sql('select json_agg(array[id,outcome] order by id) from work'));
  check(isDeepStrictEqual(rows, [...decisions].sort()), 'retirement history');
}

function simulateWorker(sql) {
  // Advance beyond all deadlines and deliver every captured ID twice.
  const ids = decisions.map(([id]) => "('" + id + "')").join(',');
  check(
    sql(`with deliveries(id) as (values ${ids})
    select count(*) from work join deliveries using(id) cross join generate_series(1,2)
    where outcome is null and due <= 60`) === '0',
    'replay eligible',
  );
  check(
    sql('select count(*) from work where due <= 60 and outcome is null') === '0',
    'catch-up eligible',
  );
  check(visible(sql, 'owner', 'login') === '2', 'fresh read');
}

test('cold restore, reconcile, restart and hand off locally', (t) => {
  const dir = mkdtempSync('/tmp/gs-drill-');
  const source = cluster(dir, 'source'), target = cluster(dir, 'target');
  const mail = localRoutes();
  let active;
  const times = {};
  const mark = (label) => {
    times[label] = Date.now();
  };
  try {
    source.start();
    active = source;
    source.verify();
    source.sql(seed);
    times.commit = Number(source.sql(`select floor(extract(epoch from
      pg_xact_commit_timestamp(xmin))*1000) from settings`));
    const image = source.sql(inventory);
    source.dump();
    source.sql(changes.join(';'));
    const frozen = source.sql(inventory);
    mark('disruption');
    mark('detection');
    mark('freeze');
    check(handoff('warning', mail.routes) === 'release', 'warning unacknowledged');
    mark('escalated');
    const support = supportCase(times.detection);
    const inbox = localRoutes();
    support.assign(inbox.routes);
    check(support.ticket.owner === 'release' && !support.reply(false), 'support routing');
    source.stop();
    active = undefined;
    mark('provision');
    target.start();
    active = target;
    target.verify();
    const { sql } = target;
    sql('create role reader nologin');
    mark('restore');
    target.restore();
    mark('loaded');
    check(sql(inventory) === image && sql("select nextval('history_id_seq')") === '3', 'image');
    check(sql('select sum(energy) from history') === '18', 'history integrity');
    mark('history');
    for (const person of ['former', 'owner', 'member']) {
      for (const method of ['login', 'grant']) check(visible(sql, person, method) === '2', 'baseline');
    }
    check(sql('select count(*) from work where due <= 60 and outcome is null') === '5', 'baseline work');
    sql(changes.slice(0, 2).join(';'));
    check(
      visible(sql, 'member', 'grant') === '0' && visible(sql, 'member', 'login') === '2',
      'revocation',
    );
    sql(changes[2]);
    check(visible(sql, 'member', 'login') === '0', 'session');
    sql(changes.slice(3).join(';'));
    check(sql(inventory) === frozen, 'through-freeze mismatch');
    for (const method of ['login', 'grant']) {
      for (const person of ['former', 'member']) {
        check(visible(sql, person, method) === '0', 'stale access');
      }
      check(visible(sql, 'owner', method) === '2', 'owner denied');
    }
    check(
      sql(`begin;
      insert into access_path values ('member','login');
      set role reader; set mock.person='member'; set mock.method='login';
      select count(*) from history; rollback;`) === '0',
      'membership on fresh login',
    );
    mark('access');
    check(
      sql('select reserve,rate,paused from settings') === '65|15|{t,t,t,f,t,f,t}',
      'intent and controls',
    );
    sql(
      decisions.map(([id, outcome]) => `update work set outcome='${outcome}' where id='${id}'`).join(
        ';',
      ),
    );
    verifyRetirement(sql);
    sql("update work set outcome=null where id='lease'");
    let blocked = false;
    try {
      verifyRetirement(sql);
    } catch (error) {
      blocked = error.message === 'retirement history';
    }
    check(blocked, 'missing retirement allowed restart');
    sql("update work set outcome='completed' where id='lease'");
    verifyRetirement(sql);
    target.stop();
    active = undefined;
    target.restart();
    active = target;
    target.verify();
    verifyRetirement(sql);
    simulateWorker(sql);
    mark('jobs');
    check(
      sql(
        'create materialized view report as select sum(energy) total from history; select total from report',
      ) === '18',
      'rebuild',
    );
    mark('report');
    check(handoff('clear', mail.routes) === 'release', 'clear unacknowledged');
    for (const sink of [mail.failed, mail.unanswered, mail.accepted]) {
      check(isDeepStrictEqual(sink, ['warning', 'clear']), 'delivery sequence');
    }
    mark('clear');
    support.ticket.verified = true;
    check(
      support.reply(sql("select count(*) from people where id='former'") === '0'),
      'private completion notice',
    );
    mark('reply');
    let previous = 0;
    for (const ms of Object.values(times)) {
      check(Number.isSafeInteger(ms) && ms > 0 && ms >= previous, 'invalid timeline');
      previous = ms;
    }
    const gap = times.disruption - times.commit;
    const minute = 60_000, hour = 60 * minute;
    for (
      const [service, milestone, rpo, rto] of [
        ['reserve', 'jobs', 5 * minute, 30 * minute],
        ['access', 'access', hour, 4 * hour],
        ['settings', 'jobs', hour, 4 * hour],
        ['history', 'history', 24 * hour, 48 * hour],
        ['aggregate', 'report', null, 48 * hour],
      ]
    ) {
      const elapsed = times[milestone] - times.disruption;
      const within = (rpo === null || gap <= rpo) && elapsed <= rto;
      t.diagnostic(
        `${service} synthetic gap=${
          rpo === null ? 'rebuilt' : gap + 'ms'
        } elapsed=${elapsed}ms within=${within}`,
      );
    }
    t.diagnostic(JSON.stringify(Object.fromEntries(
      Object.entries(times)
        .map(([label, ms]) => [label, new Date(ms).toISOString()]),
    )));
  } finally {
    active?.stop();
    rmSync(dir, { recursive: true });
  }
});
