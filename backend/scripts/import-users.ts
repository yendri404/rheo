// Usage:
//   npm run user:import -- --file users.csv
//   npm run user:import -- users.csv --skip-existing
//   npm run user:import -- --file users.csv --dry-run
//   npm run user:import -- --template > users.csv
//   docker compose exec -T api node scripts/import-users.ts - < users.csv
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { connect, migrate } from '../src/infrastructure/postgres/database.ts';
import { PostgresCompanyRepository } from '../src/infrastructure/postgres/postgres-company-repository.ts';
import { PostgresUserRepository } from '../src/infrastructure/postgres/postgres-user-repository.ts';
import { CSV_TEMPLATE, importUsersFromCsv } from '../src/users/csv-import.ts';

const USAGE = `Usage: npm run user:import -- [options] <file.csv | ->

Options:
  -f, --file <path>   Path to the CSV file (use "-" to read from stdin)
      --skip-existing Skip users whose email already exists in the database
      --dry-run       Validate the CSV against the database without creating users
      --template      Print a starter CSV template to stdout and exit
  -h, --help          Show this help message

Expected CSV columns:
  email,password,name,address,company

Notes:
  - All imported users are created as passengers (drivers are managed by administrators).
  - Every row requires an address and one existing company name.
  - Wrap values containing commas (like addresses) in double quotes.
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    file: { type: 'string', short: 'f' },
    'skip-existing': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    template: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

if (values.template) {
  process.stdout.write(CSV_TEMPLATE);
  process.exit(0);
}

const filePath = values.file ?? positionals[0];
if (!filePath) {
  console.error('Error: a CSV file path (or "-" for stdin) is required.\n');
  console.error(USAGE);
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');

const csvContent = await readInput(filePath);

const sql = connect(databaseUrl);
try {
  await migrate(sql);
  const result = await importUsersFromCsv(
    csvContent,
    {
      users: new PostgresUserRepository(sql),
      companies: new PostgresCompanyRepository(sql),
    },
    {
      skipExisting: values['skip-existing'],
      dryRun: values['dry-run'],
    },
  );

  if (result.errors.length > 0) {
    console.error(`Import aborted — ${result.errors.length} row(s) failed validation (no users were created):`);
    for (const rowError of result.errors) {
      const label = rowError.email ? `Line ${rowError.line} (${rowError.email})` : `Line ${rowError.line}`;
      console.error(`  - ${label}: ${rowError.messages.join('; ')}`);
    }
    process.exitCode = 1;
  } else if (result.dryRun) {
    for (const user of result.planned) {
      console.log(`[dry-run] Would create passenger ${user.email} (${user.company})`);
    }
    for (const skipped of result.skipped) {
      console.log(`[dry-run] Would skip ${skipped.email} (line ${skipped.line}: already exists)`);
    }
    console.log(`Dry run complete: ${result.planned.length} to create, ${result.skipped.length} skipped.`);
  } else {
    for (const user of result.created) {
      console.log(`Created passenger ${user.email} (${user.id})`);
    }
    for (const skipped of result.skipped) {
      console.log(`Skipped ${skipped.email} (line ${skipped.line}: already exists)`);
    }
    console.log(`Done: ${result.created.length} created, ${result.skipped.length} skipped.`);
  }
} finally {
  await sql.end();
}

async function readInput(path: string): Promise<string> {
  if (path === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  return readFile(path, 'utf8');
}
