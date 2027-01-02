import { describe, expect, test } from 'bun:test'
import { memTitleSimilarity } from '../../../src/core/memory/query'
import { claimDifference } from '../../../src/core/memory/same-claim'

/** Two facts that share most of their words. */
const DIFFERENT: ReadonlyArray<readonly [string, string]> = [
  ['Use pnpm, not npm, in this repository', 'Use npm, not pnpm, in the docs repository'],
  ['API requests time out after 30 seconds', 'API requests time out after 10 seconds'],
  ['Sessions are stored in Redis', 'Sessions are stored in Postgres'],
  ['Never force-push to the release branch', 'Force-push is allowed on feature branches'],
  ['Integration tests need Docker running', 'Unit tests do not need Docker'],
  ['The user prefers short answers in Turkish', 'The user prefers detailed answers in English'],
  ['Database migrations run before the deploy', 'Database migrations run after the deploy'],
  ['The payment webhook can arrive twice', 'The refund webhook arrives only once'],
  ['Dark mode colors come from tokens.css', 'Light mode colors come from theme.css'],
  ['Build fails on Node 18, use Node 22', 'Build fails on Node 22, use Node 18'],
  ['Images are resized on upload to 1024 pixels', 'Images are resized on upload to 2048 pixels'],
  ['We chose SQLite because it needs no server', 'We chose Postgres because several servers write'],
  ['Feature flags are read once at startup', 'Feature flags are read on every request'],
  ['The search index is rebuilt every night', 'The search index is rebuilt every hour'],
  ['Commits must not contain a co-author line', 'Commits must contain a ticket number'],
  ['Dates are saved in UTC and shown in local time', 'Dates are saved in local time'],
  ['The admin panel is only reachable over VPN', 'The admin panel is public behind a login'],
  ['Emails are sent through a queue', 'SMS messages are sent directly'],
  ['The flaky checkout test fails because of animation', 'The flaky login test fails because of the clock'],
  ['Passwords are hashed with argon2', 'Passwords are hashed with bcrypt'],
  ['Do not edit generated files by hand', 'Config files are edited by hand'],
  ['The CSV import skips rows with an empty email', 'The CSV import rejects the file on an empty name'],
  ['Staging uses a copy of production data', 'Staging uses synthetic data'],
  ['Rate limit is 100 requests per minute per key', 'Rate limit is 1000 requests per minute per key'],
  ['The cache lives for 5 minutes', 'The cache lives for 15 minutes'],
  ['Redis stores the job queue', 'Kafka stores the job queue'],
  ['Run the linter before a commit', 'Run the linter after a commit'],
  ['The export includes archived orders', 'The export excludes archived orders'],
  ['Retries are enabled for payments', 'Retries are disabled for payments'],
  ['Use `getUser` to load the profile', 'Use `getAccount` to load the profile'],
  ['Logs are kept for 30 days', 'Logs are kept for 30 hours'],
  ['Tests run in parallel on CI', 'Tests do not run in parallel on CI'],
  ['Only admins can delete a project', 'Admins can delete a project'],
  ['Deploy from the main branch', 'Deploy from the release branch'],
  ['The worker reads from src/queue/in.ts', 'The worker reads from src/queue/out.ts'],
  ['Port 8080 serves the API and 9090 the metrics', 'Port 9090 serves the API and 8080 the metrics'],
  ['Invoices are sent weekly', 'Invoices are sent monthly'],
  ['The user wants tabs in Go files', 'The user wants spaces in Go files'],
  ['Merge with a squash commit', 'Merge with a merge commit'],
  ['Mobile login uses OAuth', 'Desktop login uses OAuth'],
  ['The API returns null for a missing user', 'The API returns 404 for a missing user'],
  ['Set FEATURE_X=true in staging', 'Set FEATURE_X=false in staging'],
  ['Restart nginx when the certificate changes', 'Reload nginx unless the certificate changes'],
  ['Backups go to S3', 'Backups go to Azure'],
  ['The timeout applies to reads', 'The timeout applies to writes'],
  ['Ahmet reviews the billing code', 'Ayşe reviews the billing code'],
  ['Loglar 30 gün saklanır', 'Loglar 90 gün saklanır'],
  ['Testler paralel çalışır', 'Testler paralel çalışmaz'],
  ['Yedekler gece alınır', 'Yedekler sabah alınır'],
  ['Bu projede npm kullan', 'Bu projede yarn kullan'],
  ['The build needs Xcode 16', 'The build needs Xcode 17'],
  ['Store secrets in Vault', 'Store secrets in Doppler'],
  ['Never commit generated files', 'Always commit generated files'],
  ['Queue messages expire after one day', 'Queue messages expire after one week'],
  ['Prefer bun over node for scripts', 'Prefer node over bun for scripts'],
  ['The header is sticky on mobile', 'The header is sticky on desktop'],
  ['Use camelCase in JSON', 'Use snake_case in JSON'],
  ['Errors are logged to stderr', 'Errors are logged to stdout'],
  ['The sync job runs at 02:00', 'The sync job runs at 04:00'],
  ['Do not mock the database', 'Do not mock the clock'],
  ['Webhook signatures use SHA-256', 'Webhook signatures use SHA-512'],
  ['Review needs two approvals', 'Review needs one approval'],
  ['The user likes long commit messages', 'The user likes short commit messages'],
  ['Avoid class components', 'Avoid inline styles'],
  ['Kullanıcı karanlık temayı seviyor', 'Kullanıcı açık temayı seviyor'],
  ['Sunucu Frankfurt bölgesinde', 'Sunucu Londra bölgesinde'],
  ['Yayın cuma günü yapılmaz', 'Yayın pazartesi günü yapılmaz'],
  ['CI caches node_modules', 'CI caches the Docker layers'],
  ['Import the client from `Foo`', 'Import the client from `foo`'],
  ['Stop the worker when retries < 5', 'Stop the worker when retries > 5'],
  ['Keep the pool at size >= 10', 'Keep the pool at size <= 10'],
  ['The clock offset is -1 seconds', 'The clock offset is -2 seconds'],
  ['The clock offset is -1 seconds', 'The clock offset is 1 seconds'],
  ['Retry the upload 3-5 times', 'Retry the upload 3-8 times'],
  ['Alert when the queue holds more than 100 jobs', 'Alert when the queue holds fewer than 100 jobs'],
  ['The probe waits 500 ms for an answer', 'The probe waits 500 seconds for an answer'],
]

/** One fact said twice with much the same words. */
const RESTATED: ReadonlyArray<readonly [string, string]> = [
  ['Use SQLite FTS5 as the default memory index', 'Use SQLite FTS5 as the default index for memory'],
  ['The cache lives for 5 minutes', 'Cache entries live for 5 minutes'],
  ['Run the linter before a commit', 'The linter must run before each commit'],
  ['Backups go to S3', 'The backups are uploaded to S3'],
  ['Deploy from the main branch', 'Deployments go out from the main branch'],
  ['Use `getUser` to load the profile', 'Load the profile with `getUser`'],
  ['Retries are disabled for payments', 'Payment retries are disabled'],
  ['Logs are kept for 30 days', 'The log retention is 30 days'],
  ['The worker reads from src/queue/in.ts', 'src/queue/in.ts is what the worker reads from'],
  ['Tests do not run in parallel on CI', 'CI does not run the tests in parallel'],
  ['Only admins can delete a project', 'Deleting a project is only for admins'],
  ['Invoices are sent weekly', 'The invoices go out weekly'],
  ['Set FEATURE_X=true in staging', 'Staging needs FEATURE_X=true'],
  ['Loglar 30 gün saklanır', 'Loglar 30 gün boyunca saklanır'],
  ['Testler paralel çalışmaz', 'Testler paralel olarak çalışmaz'],
  ['Redis stores the job queue', 'The job queue is stored in Redis'],
  ['The build needs Xcode 16', 'Xcode 16 is needed for the build'],
  ['Store secrets in Vault', 'Secrets are stored in Vault'],
  ['Never commit generated files', 'Generated files are never committed'],
  ['The sync job runs at 02:00', 'The sync job starts its run at 02:00'],
  ['Errors are logged to stderr', 'The errors are logged to stderr'],
  ['Do not mock the database', 'The database must not be mocked'],
  ['Use camelCase in JSON', 'JSON uses camelCase'],
  ['Webhook signatures use SHA-256', 'SHA-256 is used for the webhook signature'],
  ['Yayın cuma günü yapılmaz', 'Cuma günü yayın yapılmaz'],
  ['Sunucu Frankfurt bölgesinde', 'Sunucu Frankfurt bölgesinde çalışıyor'],
]

describe('claimDifference', () => {
  // Below 0.6 the words alone never fold two memories, so the gate only has to hold from there on.
  const close = DIFFERENT.filter(([a, b]) => memTitleSimilarity(a, b) >= 0.6)

  test('at least 40 of the examples share enough words to be taken for one memory', () => {
    expect(close.length).toBeGreaterThanOrEqual(40)
  })

  for (const [a, b] of close) {
    test(`kept apart: ${a} | ${b}`, () => {
      expect(claimDifference({ title: a }, { title: b })).toBeDefined()
      expect(claimDifference({ title: b }, { title: a })).toBeDefined()
    })
  }

  test('most restatements pass, and a reader sees nearly all of them', () => {
    const passed = (attended: boolean): number => RESTATED.filter(([a, b]) => claimDifference({ title: a }, { title: b }, { attended }) === undefined).length
    expect(passed(false)).toBeGreaterThanOrEqual(Math.floor(RESTATED.length * 0.8))
    expect(passed(true)).toBeGreaterThanOrEqual(RESTATED.length - 1)
  })

  test('the reason names what differs', () => {
    const why = (a: string, b: string, o = {}): string | undefined => claimDifference({ title: a }, { title: b }, o)
    expect(why('Requests time out after 30 seconds', 'Requests time out after 10 seconds')).toBe('number: 30 / 10')
    expect(why('Port 8080 serves the API and 9090 the metrics', 'Port 9090 serves the API and 8080 the metrics')).toStartWith('number: ')
    expect(why('Sessions are stored in Redis', 'Sessions are stored in Postgres')).toBe('name: Redis / Postgres')
    expect(why('Tests run in parallel', 'Tests do not run in parallel')).toBe('negation')
    expect(why('Testler paralel çalışır', 'Testler paralel çalışmaz')).toBe('negation')
    expect(why('Use pnpm, not npm', 'Use npm, not pnpm')).toBe('refused: npm / pnpm')
    expect(why('Only admins can delete a project', 'Admins can delete a project')).toBe('condition')
    expect(why('Run the linter before a commit', 'Run the linter after a commit')).toBe('opposite: before / after')
  })

  test('a plain word swapped for another is left to a reader, and separates when nobody reads', () => {
    const a = { title: 'Deploy from the main branch' }
    const b = { title: 'Deploy from the release branch' }
    expect(claimDifference(a, b, { attended: true })).toBeUndefined()
    expect(claimDifference(a, b)).toBe('wording: main / release')
  })

  test('a text that only adds to a memory may bring a number the memory lacks, but not replace one', () => {
    expect(claimDifference({ title: 'The worker restarts on a crash' }, { title: 'The worker restarts on a crash within 5 seconds' }, { adds: true })).toBeUndefined()
    expect(claimDifference({ title: 'The worker restarts on a crash' }, { title: 'The worker restarts on a crash within 5 seconds' })).toBe('number: none / 5')
    expect(claimDifference({ title: 'Logs are kept for 30 days' }, { title: 'Logs are kept for 90 days' }, { adds: true })).toBe('number: 30 / 90')
  })

  test('an update may bring numbers, but not swap the ones there are or give another amount of the same thing', () => {
    const d = (a: string, b: string): string | undefined => claimDifference({ title: 'Retry policy', summary: a }, { title: 'Retry policy', summary: b }, { adds: true, attended: true })
    const old = 'Wait 30 seconds and retry 10 times'
    expect(d(old, 'Wait 10 seconds and retry 30 times, log after 5 failures')).toStartWith('number')
    expect(d('Ports 8080 and 9090', 'Ports 9090, 8080 and 7070')).toStartWith('number')
    expect(d('Ports 8080 and 9090', 'Ports 8080, 9090 and 7070')).toBeUndefined()
    expect(d('Wait 30 seconds', 'Wait 10 seconds and retry 30 times')).toBe('number: 30 / 10')
    expect(d('Wait 5 seconds, then 5 minutes', 'Wait 5 seconds')).toBeUndefined()
    expect(d(old, 'Wait 30 seconds and retry 10 times, log after 5 failures')).toBeUndefined()
    expect(d(old, 'Log after 5 failures, wait 30 seconds and retry 10 times')).toBeUndefined()
  })

  test('the summaries count when each has a number the other lacks', () => {
    const t = 'The API has a rate limit'
    expect(claimDifference({ title: t, summary: '100 requests a minute' }, { title: t, summary: '1000 requests a minute' })).toBe('number: 100 / 1000')
    expect(claimDifference({ title: t, summary: '100 requests a minute' }, { title: t, summary: 'requests are limited' })).toBeUndefined()
  })

  test('equal titles are two claims when their summaries say the opposite', () => {
    const t = 'How the billing job treats failed invoices'
    const d = (a: string, b: string, o = {}): string | undefined => claimDifference({ title: t, summary: a }, { title: t, summary: b }, o)
    for (const o of [{}, { judged: true }, { attended: true }, { adds: true, attended: true }]) {
      expect(d('Do retry failed invoices', 'Do not retry failed invoices', o)).toBe('negation')
      expect(d('Retry failed invoices before the report', 'Retry failed invoices after the report', o)).toStartWith('opposite')
      expect(d('Always retry', 'Never retry', o)).toBeDefined()
      expect(d('It gives up in 30 seconds', 'The limit is 10 seconds', o)).toBe('number: 30 / 10')
      for (const [x, y] of [['Redis', 'Postgres'], ['redis', 'postgres'], ['Redis', 'Postgres.'], ['tabs', 'spaces'], ['C', 'R'], ['Main branch', 'Release branch']]) expect({ x, y, same: d(x as string, y as string, o) === undefined }).toEqual({ x, y, same: false })
      expect(d('Redis', 'redis', o)).toBeUndefined()
      expect(d('Kept in Redis', 'It lives in Postgres', o)).toStartWith('name: ')
      expect(d('Retry failed invoices', 'Retry failed invoices twice a day', o)).toBeUndefined()
      expect(d('Retry failed invoices', 'The job tries them again 3 times', o)).toBeUndefined()
    }
    const [a, b] = ['The reader fails on CRLF line endings of an import', 'A file from Windows showed the same failure again today']
    expect([d(a as string, b as string, { adds: true, attended: true }), d(a as string, b as string)]).toEqual([undefined, 'name: CRLF / Windows'])
  })

  test('the start of a sentence, arrows and placeholders are no difference', () => {
    const t = (a: string, b: string): string | undefined => claimDifference({ title: a }, { title: b }, { attended: true })
    expect(t('Argon2 hashes the passwords', 'The passwords are hashed by argon2')).toBeUndefined()
    expect(t('Run `deploy <name>` -> it builds first', 'Run `deploy <name>`: it builds first')).toBeUndefined()
    expect(t('Retry while the count is ≤ 5', 'Retry while the count is <= 5')).toBeUndefined()
  })

  test('another word for "from then on" is no difference, a word that says another time is one', () => {
    const t = (a: string, b: string): string | undefined => claimDifference({ title: a }, { title: b })
    expect(t('Orders in the archive expire after a week', 'Archive orders expire when a week has passed')).toBeUndefined()
    expect(t('Orders expire after the checkout', 'Orders expire during the checkout')).toContain('wording')
    expect(t('Orders expire after the checkout', 'Orders expire before the checkout')).toContain('opposite')
  })
})
