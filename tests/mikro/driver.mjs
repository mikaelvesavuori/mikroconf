// Mikro-conformance driver for mikroconf.
//
// This file is APPENDED to the esbuild bundle of src/index.ts (with the
// bundle's `export {...}` tail stripped) by tests/mikro/twin.mjs, and the
// result is executed under BOTH node and mikro. Plain JavaScript in
// mikro's frozen subset: no imports of its own (appended imports land
// mid-file, a SyntaxError), no test framework, no node:assert.
// `MikroConf`, `parsers` and `validators` are the bindings the stripped
// bundle provides at top level.
//
// Every row prints exactly one line of deterministic JSON; the twin
// runner byte-diffs the two transcripts, so node is the oracle and any
// divergence — or any loud refusal from mikro — fails the gate.
//
// Phases (selected via MIKROCONF_PHASE):
//   full   (default) — the parsers/validators/getHelpText batteries and the
//                      pure-object + argv paths, in a fresh EMPTY dir
//                      (the "missing file" rows rely on that)
//   verify            — a COLD process reads the config.json the runner
//                       seeded (the fs face: load, precedence chain, fileExists)
//   corrupt           — a COLD process starts against garbage bytes the
//                       runner planted; the lib flags the file (stderr) and
//                       proceeds with defaults + explicit config
//
// The engines run with cwd = the per-phase scratch dir, so the relative
// "config.json" resolves per engine while the lib's own
// "Loaded configuration from config.json" line stays byte-identical.
// No timers — every row is synchronous; nothing to sweep; object key
// order is deterministic by construction (no maps, no date fields).

const phase = process.env.MIKROCONF_PHASE || 'full';

const json = (value) => JSON.stringify(value);

// Every error row prints verdicts and stable app-level substrings — engine
// error strings diverge legitimately and live in stderr by design here.
const throws = (fn, marker) => {
  try {
    fn();
    return ['no-throw', null];
  } catch (error) {
    const message = error?.message ? String(error.message) : String(error);
    return [true, marker ? message.includes(marker) : null];
  }
};

async function full() {
  // ── defaults + path ──
  const basic = new MikroConf({
    options: [{ path: 'server.port', defaultValue: 3000 }]
  });
  console.log('basic:', json(basic.getValue('server.port')));

  // ── precedence: defaults ← explicit config ← CLI (the file slot is the verify phase)
  const conf = new MikroConf({
    config: { server: { port: 5000 }, feature: { tls: false } },
    options: [
      { flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int },
      { flag: '--tls', path: 'feature.tls', isFlag: true }
    ],
    args: ['--port', '8080', '--tls']
  });
  console.log('precedence-cli:', json(conf.getValue('server.port'))); // 8080 beats config 5000 beats default 3000
  console.log('precedence-flag:', json(conf.getValue('feature.tls'))); // true
  console.log('get:', json(conf.get()));

  // ── the parsers battery (from tests/unit/parsers.test.ts, in miniature)
  console.log(
    'int:',
    json([
      parsers.int('123'),
      parsers.int('+42'),
      parsers.int(' 789 '),
      parsers.int('-456'),
      parsers.int('0123'),
      parsers.int('9007199254740991')
    ])
  );
  console.log('int-throws:', json(throws(() => parsers.int('abc'), 'as an integer')));
  console.log('int-throws-float:', json(throws(() => parsers.int('123.45'), 'as an integer')));
  const parsedFloat = parsers.float('Infinity');
  console.log(
    'float:',
    json([
      parsers.float('3.14'),
      parsers.float('1e3'),
      parsers.float('-2.718'),
      parsers.float('42.0')
    ])
  );
  // JSON.stringify(Infinity) is null — a byte-parity row would hide a break; verdicts instead
  console.log(
    'float-infinity:',
    json([
      parsedFloat === Number.POSITIVE_INFINITY,
      parsers.float('-Infinity') === Number.NEGATIVE_INFINITY
    ])
  );
  console.log('float-throws:', json(throws(() => parsers.float('abc'), 'as a number')));
  console.log(
    'boolean:',
    json([
      parsers.boolean('TRUE'),
      parsers.boolean('no'),
      parsers.boolean('1'),
      parsers.boolean('N')
    ])
  );
  console.log('boolean-throws:', json(throws(() => parsers.boolean('maybe'), 'as a boolean')));
  console.log('array:', json(parsers.array('a, b , c')));
  console.log('json:', json(parsers.json('{"a":1,"b":[2,3]}')));
  // the json parser wraps the engine's own error in app-level text — stable
  console.log('json-throws:', json(throws(() => parsers.json('{nope'), 'as JSON')));

  // ── the validators battery (from tests/unit/validators.test.ts)
  const range = validators.range(1, 10);
  console.log('range:', json([range(5), range(20)]));
  const pattern = validators.pattern(/^[a-z]+$/, 'must be lowercase');
  console.log('pattern:', json([pattern('abc'), pattern('ABC')]));
  const oneOf = validators.oneOf(['dev', 'prod']);
  console.log('oneOf:', json([oneOf('dev'), oneOf('staging')]));
  // fresh EMPTY dir in this phase — the file cannot exist; prints the app text
  console.log('fileExists-missing:', json(validators.fileExists('config.json')));

  // ── schema validators via get(): the ValidationError shape (name, cause, message).
  // autoValidate is left ON (the default) — with it off, get() tolerates by design
  // and this row would print no-throw.
  try {
    const bad = new MikroConf({
      config: { server: { port: 80 } },
      validators: [
        {
          path: 'server.port',
          validator: (v) => v > 1000 || 'port must exceed 1000',
          message: 'bad port'
        }
      ]
    });
    bad.get();
    console.log('schema: no-throw');
  } catch (error) {
    console.log('schema:', json(true));
    console.log(
      'schema-name:',
      json(error.name === 'ValidationError' && error.constructor.name === 'ValidationError')
    );
    console.log('schema-cause:', json(error.cause));
    console.log('schema-message:', json(error.message));
  }

  // ── CLI-side failures skip the option, never crash the boot: a bad parse
  // is caught (stderr), the same flag still applies later in argv
  const parsed = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['--port', 'abc', '--port', '9090']
  });
  console.log('cli-bad-parse-recovers:', json(parsed.getValue('server.port')));

  // validator refuses the CLI value (false verdict) — option skipped, value survives
  const rejected = new MikroConf({
    config: { server: { port: 80 } },
    options: [{ flag: '--port', path: 'server.port', validator: () => false }],
    args: ['--port', '9999']
  });
  console.log('cli-validator-refuses:', json(rejected.getValue('server.port')));

  // string-verdict refusal behaves the same (skip, not throw)
  const refused = new MikroConf({
    config: { server: { port: 80 } },
    options: [
      { flag: '--port', path: 'server.port', validator: (v) => v < 1000 || 'port must be small' }
    ],
    args: ['--port', '9999']
  });
  console.log('cli-validator-string-refuses:', json(refused.getValue('server.port')));

  // ── flags: on and off
  const flagged = new MikroConf({
    options: [
      { flag: '--debug', path: 'app.debug', isFlag: true, defaultValue: false },
      { flag: '--verbose', path: 'app.verbose', isFlag: true, defaultValue: false }
    ],
    args: ['--debug']
  });
  console.log('flag-on:', json(flagged.getValue('app.debug')));
  console.log('flag-off:', json(flagged.getValue('app.verbose')));

  // ── setValue: scalar overwrite vs object MERGE
  const settable = new MikroConf({ config: { server: { port: 80, host: 'localhost' } } });
  settable.setValue('server.port', 8080);
  settable.setValue('server', { tls: true });
  console.log('set:', json(settable.get()));

  // ── fallback default on a missing path
  console.log('fallback:', json(settable.getValue('nope.deep.path', 'fallback')));

  // ── autoValidate off: get() tolerates, validate() throws on demand
  const lazy = new MikroConf({
    config: { q: 1 },
    autoValidate: false,
    validators: [{ path: 'q', validator: (v) => v > 5 || 'q must exceed 5' }]
  });
  console.log('lazy-get:', json(lazy.get()));
  console.log('lazy-validate:', json(throws(() => lazy.validate(), 'q must exceed 5')));

  // ── validate(): the literal-false verdict throws the DECLARED message —
  // a distinct branch from the string verdict rowed above
  console.log(
    'validate-false-verdict:',
    json(
      throws(() => {
        const f = new MikroConf({
          config: { server: { port: 80 } },
          autoValidate: false,
          validators: [{ path: 'server.port', validator: () => false, message: 'declared message' }]
        });
        f.validate();
      }, 'declared message')
    )
  );

  // ── parseCliArgs: the argv-shaped skip (args[0] looks like the node
  // binary), the dangling flag, the dash-value, and the unknown arg
  const argvShaped = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['/usr/local/bin/node', 'app.js', '--port', '7070']
  });
  console.log('argv-skip:', json(argvShaped.getValue('server.port'))); // 7070 — the first two were skipped
  const argvExe = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['node.exe', 'app.js', '--port', '1111']
  });
  console.log('argv-skip-exe:', json(argvExe.getValue('server.port'))); // 1111 via the node.exe branch
  const argvNotNode = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['--port', '9090']
  });
  console.log('argv-no-skip:', json(argvNotNode.getValue('server.port'))); // 9090 — plain args are not skipped
  const dangling = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['--port']
  });
  console.log('dangling-flag:', json(dangling.getValue('server.port'))); // 3000 — "Missing value" (stderr), default survives
  const dashValue = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['--port', '-1']
  });
  console.log('dash-value-skipped:', json(dashValue.getValue('server.port'))); // 3000 — '-1' reads as missing value
  const withUnknown = new MikroConf({
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['--who-knows', 'x', '--port', '8080']
  });
  console.log('unknown-arg-ignored:', json(withUnknown.getValue('server.port'))); // 8080

  // ── deepMerge edge inputs: an explicit undefined is SKIPPED (default
  // survives), a null OVERWRITES, and arrays replace (never merge)
  const mergeEdges = new MikroConf({
    options: [
      { path: 'a.undef', defaultValue: 'default-survives' },
      { path: 'a.nulled', defaultValue: 'was-here' },
      { path: 'a.arr', defaultValue: 123 }
    ],
    config: { a: { undef: undefined, nulled: null, arr: ['replaced'] } }
  });
  console.log('merge-edges:', json(mergeEdges.get()));

  // ── setValueAtPath: a non-object intermediate is REPLACED, not refused
  const colliding = new MikroConf({ config: { a: 5 } });
  colliding.setValue('a.b', 1);
  console.log('collide-path:', json(colliding.get()));

  // ── setValue: an object value onto a NON-object current value overwrites
  // directly (the fall-through branch — no merge, no residue)
  const overwriting = new MikroConf({ config: { a: 5 } });
  overwriting.setValue('a', { deep: true });
  console.log('set-over-non-object:', json(overwriting.get()));

  // ── setValue with an ARRAY current value: no merge — the !Array.isArray
  // fall-through sets directly; and with a FALSY current (0): the || {}
  // merges into a fresh object
  const arrayCurrent = new MikroConf({ config: { a: [1, 2] } });
  arrayCurrent.setValue('a', { x: 1 });
  console.log('set-over-array:', json(arrayCurrent.get()));
  const falsyCurrent = new MikroConf({ config: { z: 0 } });
  falsyCurrent.setValue('z', { x: 1 });
  console.log('set-over-falsy:', json(falsyCurrent.get()));

  // ── a CUSTOM parser that throws a non-Error value: booked via the
  // String(error) branch (stderr), the option is skipped, never fatal
  const customThrows = new MikroConf({
    options: [
      {
        flag: '--odd',
        path: 'x.odd',
        defaultValue: 'untouched',
        parser: () => {
          throw 'a plain string';
        }
      },
      { flag: '--fine', path: 'x.fine', defaultValue: 'untouched', parser: (v) => v }
    ],
    args: ['--odd', 'anything', '--fine', 'ok']
  });
  console.log(
    'custom-parser-throw-alone:',
    json([customThrows.getValue('x.odd'), customThrows.getValue('x.fine')])
  );

  // ── pattern validator with NO custom message: the built-in fallback text
  const unworded = validators.pattern(/^[a-z]+$/);
  console.log('pattern-fallback:', json(unworded('ABC')));

  // ── a false-verdict validator with NO declared message: the
  // 'Validation did not pass' fallback inside ValidationError
  console.log(
    'validation-no-message:',
    json(
      throws(() => {
        const silentBad = new MikroConf({
          config: { server: { port: 80 } },
          autoValidate: false,
          validators: [{ path: 'server.port', validator: () => false }]
        });
        silentBad.validate();
      }, 'Validation did not pass')
    )
  );

  // ── an option with no defaultValue contributes nothing to defaults;
  // the path answers undefined until a CLI value or explicit fallback sets it
  const noDefault = new MikroConf({
    options: [{ flag: '--color', path: 'ui.color' }],
    args: []
  });
  console.log('no-default-path-absent:', json(noDefault.getValue('ui.color', 'teal'))); // 'teal' — explicit fallback
  const withCli = new MikroConf({
    options: [{ flag: '--color', path: 'ui.color' }],
    args: ['--color', 'red']
  });
  console.log('no-default-cli-set:', json(withCli.getValue('ui.color'))); // 'red'

  // ── validators.minLength — a whole validator the earlier rows never touched
  const minLen = validators.minLength(3);
  console.log('minLength:', json([minLen('abc'), minLen('ab')]));

  // ── range is inclusive on both bounds
  console.log('range-bounds:', json([range(1), range(10)]));

  // ── float: the '.5' and '5.' regex alternatives, and an uppercase-E exponent with a minus
  console.log(
    'float-forms:',
    json([parsers.float('.5'), parsers.float('5.'), parsers.float('1E-2')])
  );

  // ── boolean: the remaining tolerance spellings, and a word outside the tables
  console.log(
    'boolean-forms:',
    json([parsers.boolean('YES'), parsers.boolean('Y'), parsers.boolean('False')])
  );
  console.log('boolean-throws-word:', json(throws(() => parsers.boolean('on'), 'as a boolean')));

  // ── json: primitives, negative zero, and exponent overflow — mikro's own
  // JSON.parse/stringify is the subject in these rows
  console.log(
    'json-primitives:',
    json([
      parsers.json('42'),
      parsers.json('"s"'),
      parsers.json('null'),
      parsers.json('true'),
      parsers.json('1e2')
    ])
  );
  // JSON.stringify(-0) is "0" — the -0 itself must survive the parse
  console.log(
    'json-negative-zero:',
    json(JSON.stringify(parsers.json('-0')) === '0' && Object.is(parsers.json('-0'), -0))
  );
  console.log('json-overflow:', json(parsers.json('1e999') === Number.POSITIVE_INFINITY));

  // ── getHelpText is deterministic from options
  const helper = new MikroConf({
    options: [
      {
        flag: '--port',
        path: 'server.port',
        defaultValue: 3000,
        description: 'the port to listen on'
      },
      { flag: '--debug', path: 'app.debug', isFlag: true, description: 'enable debug output' }
    ]
  });
  console.log('help:', json(helper.getHelpText()));

  // ── missing file: no load, no throw, defaults + config survive
  const missing = new MikroConf({
    configFilePath: 'config.json',
    config: { server: { port: 1234 } }
  });
  console.log('missing-file:', json(missing.get()));

  // ── prototype-pollution hardening: unsafe keys are skipped during merge,
  // unsafe set paths refuse loudly, unsafe get paths answer undefined
  const hardened = new MikroConf({
    config: JSON.parse(
      '{"__proto__":{"polluted":"yes"},"server":{"port":1234,"__proto__":{"polluted":"yes"}}}'
    )
  });
  console.log('hardened-get:', json(hardened.get()));
  console.log(
    'hardened-values:',
    json([hardened.getValue('server.port'), undefined === {}.polluted])
  );
  const objOverScalar = new MikroConf({
    options: [{ path: 'a.thing', defaultValue: 'scalar' }],
    config: { a: { thing: { deep: true } } }
  });
  console.log('merge-object-over-scalar:', json(objOverScalar.getValue('a.thing')));
  const unsafeSet = new MikroConf({});
  console.log(
    'unsafe-set-throws:',
    json(throws(() => unsafeSet.setValue('__proto__.polluted', 'yes'), 'unsafe path'))
  );
  console.log(
    'unsafe-nested-set-throws:',
    json(throws(() => unsafeSet.setValue('a.constructor.prototype.polluted', 'yes'), 'unsafe path'))
  );
  const unsafeGet = new MikroConf({ config: { a: 1 } });
  console.log('unsafe-get:', json(unsafeGet.getValue('__proto__.polluted', 'fallback')));

  console.log('full: done');
}

async function verify() {
  // COLD read of the config.json the runner seeded. The lib prints its own
  // "Loaded configuration from config.json" line (stdout) — relative path,
  // identical bytes in both engines.
  const fileconf = new MikroConf({
    configFilePath: 'config.json',
    config: { app: { name: 'OverrideName' } },
    options: [
      { flag: '--env', path: 'app.env', defaultValue: 'dev, prod, staging', parser: parsers.array }
    ],
    args: []
  });
  console.log('file:', json(fileconf.get()));
  console.log(
    'file-values:',
    json([
      fileconf.getValue('server.port'),
      fileconf.getValue('server.host'),
      fileconf.getValue('feature.cache.ttl'),
      fileconf.getValue('app.environments'),
      fileconf.getValue('app.name'), // overridden
      fileconf.getValue('app.env') // default, array-parsed but untouched
    ])
  );

  // full precedence chain WITH the file: defaults(3000) ← file(4000) ← config(5000) ← CLI(8080)
  const chain = new MikroConf({
    configFilePath: 'config.json',
    config: { server: { port: 5000 } },
    options: [{ flag: '--port', path: 'server.port', defaultValue: 3000, parser: parsers.int }],
    args: ['--port', '8080']
  });
  console.log('chain:', json(chain.getValue('server.port'))); // 8080
  console.log('chain-host:', json(chain.getValue('server.host'))); // the file survives where not overridden

  // the file now exists — the same validator row flipped
  console.log('fileExists-seeded:', json(validators.fileExists('config.json')));

  console.log('verify: done');
}

async function corrupt() {
  // COLD start against the garbage bytes the runner planted. The lib flags
  // the unreadable file on stderr (engine text diverges legitimately there)
  // and proceeds: no load line on stdout, explicit config + defaults hold.
  const conf = new MikroConf({
    configFilePath: 'config.json',
    config: { server: { port: 7000 } },
    options: [{ path: 'server.host', defaultValue: 'fallback-host' }]
  });
  console.log('corrupt-port:', json(conf.getValue('server.port'))); // 7000 — explicit config survives
  console.log('corrupt-host:', json(conf.getValue('server.host'))); // "fallback-host" — the file contributed nothing
  console.log('corrupt-get:', json(conf.get()));
  console.log('corrupt: done');
}

async function empty() {
  // COLD start against a ZERO-BYTE config.json the runner planted — a
  // distinct fs read path from the garbage bytes: readFileSync answers ""
  // and JSON.parse("") fails. The contract is the same as corrupt: the lib
  // flags the file on stderr and the defaults + explicit config hold.
  const conf = new MikroConf({
    configFilePath: 'config.json',
    config: { server: { port: 7100 } },
    options: [{ path: 'server.host', defaultValue: 'fallback-host' }]
  });
  console.log('empty-port:', json(conf.getValue('server.port')));
  console.log('empty-host:', json(conf.getValue('server.host')));
  console.log('empty-get:', json(conf.get()));
  console.log('empty: done');
}

const run =
  phase === 'verify' ? verify : phase === 'corrupt' ? corrupt : phase === 'empty' ? empty : full;

run().catch((error) => {
  console.log('FATAL:', error?.message ? error.message : String(error));
});
