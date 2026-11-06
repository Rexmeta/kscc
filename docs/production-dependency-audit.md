# Production release gates

Run the production dependency check with:

```sh
npm run audit:production
```

The check audits only dependencies installed for production
(`npm audit --omit=dev --json`). It fails when the installed tree contains an
advisory entry, so a release must not silently ship a known production
dependency finding. The command does not upgrade packages or change the
lockfile; resolve findings in a separate reviewed dependency change.

## Previous resolution

As of September 4, 2026, the production audit passes with no advisory entries.
The request-parsing chain was upgraded to Express `5.2.1`, which resolves to
body-parser `2.3.0` and qs `6.16.0` in the lockfile. This is a direct
dependency upgrade, not an audit override or accepted exception.

Express 5 requires named wildcard parameters, so the development and
production SPA fallbacks use the `/{*splat}` form and the object-storage
route uses `/objects{/*objectPath}`. The existing JSON and URL-encoded
limits, rate-limit middleware, health probes, route registration, and
object-storage ACL handling were checked against the upgraded runtime.

The complete reproducible release gate is:

```sh
set -euo pipefail
npm ci
npm run audit:production
npm run check
npm test
npm run build
```

After the built application is running, verify the application contract
separately:

```sh
curl --fail --silent --show-error https://<deployed-host>/healthz
curl --fail --silent --show-error https://<deployed-host>/readyz
```

`/healthz` returns HTTP 200 with `{"status":"ok"}` when the process can
respond. `/readyz` returns HTTP 200 with `{"status":"ready"}` only after the
database connectivity check succeeds, and HTTP 503 with
`{"status":"not_ready"}` otherwise. Neither response contains environment
variables, connection strings, or internal error details.

## Dependency findings checked November 5, 2026

- Upgraded `express-rate-limit` to `^8.7.3` and constrained its transitive
  `ip-address` dependency to `^10.7.6`. The parent still accepts older
  vulnerable versions, so the scoped override prevents their reuse.
  This fixes GHSA-h3mg-xc3c-68pw and GHSA-j6r3-76f7-8jcv, which affect
  `ip-address <=10.7.0`, and also avoids GHSA-rxp7-6hxx-x8q5
  (`<=10.7.3`).
- [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
  for `braces@3.0.3` was withdrawn on October 23, 2026. The publisher
  states that it is not a practically exploitable vulnerability.
  `3.0.3` remains the latest published version and no patched version is
  listed. Retain the existing Tailwind build dependency rather than
  replacing it or suppressing the audit. No audit exception was added.
- The full npm audit currently reports other findings outside this
  targeted remediation. The earlier clean-audit result above is
  historical, not a statement that the current release gate passes.
- Clean-install verification was initially blocked by the package
  firewall for the existing `proxy-addr@2.0.7` critical finding. Upgraded
  Express within major version 5 to `^5.3.0`, whose dependency range
  requires patched `proxy-addr@^2.0.8`, so installs do not bypass the
  firewall.

## Follow-up remediation verified November 5, 2026

The following versions resolve all 11 findings in the dependency remediation
request, including repeated advisories against Vite and both installed selector
parser versions:

| Package | Resolved version | Advisory |
| --- | --- | --- |
| body-parser | 2.4.0 | GHSA-27r3-jxmh-p828 |
| Vite | 6.4.5 | GHSA-587h-7wmj-h5pm, GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-rq7h-c2jc-7f22, GHSA-9jrq-w75r-8gcw |
| source-map-js | 1.2.2 | GHSA-68fv-2mgg-jv7q |
| Zod | 4.6.7 | GHSA-mrhx-c7xc-m3w5 |
| qs | 6.17.1 | GHSA-6pq8-jhm2-2vcw |
| postcss-selector-parser | 6.1.5 | GHSA-rj75-hqrm-r3gf |

Express now resolves to 5.3.0. Patched transitive minimums are enforced with
npm overrides because the latest compatible parents still permit the affected
versions. Typography pins selector-parser 6.0.10; its override stays within
major version 6 rather than migrating the site's Tailwind 3 styles to Tailwind 4.
There are no advisory exceptions or disabled audit checks.

Zod requires a major upgrade. Its integrations were updated together:
drizzle-zod 0.8.3, @hookform/resolvers 7.0.3, and zod-validation-error 5.0.0.
The app uses the patched Zod 4 API, not the bundled legacy `zod/v3` API.
API validation still returns the `errors` response property, sourced from
Zod's `issues`. Form input and parsed output types are separate, and partial
updates deliberately omit creation defaults to preserve existing stored values.

Verification:

- `npm ci`: successful; zero vulnerabilities.
- `npm audit` and `npm run audit:production`: zero findings.
- `npm run check` and `npm run build`: successful.
- `npm run test:dependencies`: focused coverage for bounded collection rejection,
  form defaults/transforms/errors, URL/date normalization, partial updates,
  Drizzle schema compatibility, malformed compressed bodies, and public API
  validation responses.
- The full `npm test` run initially reported 98 passing and 16 failing tests.
  One failure exposed the Zod optional/default behavior and was corrected;
  its existing partner-contract test passes when rerun in isolation.
  Other failures involve old bearer-token/CSRF fixtures, cache-header
  expectations, and shared database history/scheduled-claim fixtures.
  The full suite is not a passing release gate; do not treat the clean audits
  or focused compatibility tests as a substitute for resolving those failures.