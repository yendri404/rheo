import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { InMemoryCompanyRepository } from '../src/infrastructure/memory/in-memory-company-repository.ts';
import { InMemoryUserRepository } from '../src/infrastructure/memory/in-memory-user-repository.ts';
import { AuthService } from '../src/users/auth-service.ts';
import { CSV_TEMPLATE, importUsersFromCsv, parseCsv } from '../src/users/csv-import.ts';
import { hashPassword } from '../src/users/password.ts';

async function setup() {
  const companies = new InMemoryCompanyRepository();
  const users = new InMemoryUserRepository(companies);
  const eureka = await companies.create('Eureka', []);
  const acme = await companies.create('Acme', []);
  const auth = new AuthService(users);
  return { companies, users, eureka, acme, auth };
}

describe('parseCsv', () => {
  it('handles UTF-8 BOM, CRLF, quoted commas, escaped quotes, and blank lines', () => {
    const raw =
      '\uFEFFemail,password,name,address,company\r\n' +
      'ana@test.dev,secret123,"Ana ""La Jefa"" Perez","Av. Principal, Edif. Sol",Eureka\r\n' +
      '\r\n' +
      'luis@test.dev,secret123,Luis Gomez,Calle 2 #45,Acme\r\n';

    const parsed = parseCsv(raw);
    expect(parsed.delimiter).toBe(',');
    expect(parsed.rows).toEqual([
      { line: 1, cells: ['email', 'password', 'name', 'address', 'company'] },
      {
        line: 2,
        cells: ['ana@test.dev', 'secret123', 'Ana "La Jefa" Perez', 'Av. Principal, Edif. Sol', 'Eureka'],
      },
      { line: 4, cells: ['luis@test.dev', 'secret123', 'Luis Gomez', 'Calle 2 #45', 'Acme'] },
    ]);
  });

  it('auto-detects semicolon-delimited CSVs', () => {
    const raw = 'email;password;name;address;company\nana@test.dev;secret123;Ana;Calle 1;Eureka\n';
    const parsed = parseCsv(raw);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows[1]?.cells).toEqual(['ana@test.dev', 'secret123', 'Ana', 'Calle 1', 'Eureka']);
  });

  it('rejects unclosed quotes with the starting line number', () => {
    const raw = 'email,password,name,address,company\nana@test.dev,secret123,"Ana,Calle 1,Eureka';
    expect(() => parseCsv(raw)).toThrow(/Unclosed quoted field starting on line 2/);
  });
});

describe('importUsersFromCsv', () => {
  it('imports the starter template file and creates working passenger accounts', async () => {
    const { users, companies, auth, eureka } = await setup();
    const templateFile = await readFile(new URL('../scripts/users-template.csv', import.meta.url), 'utf8');
    expect(templateFile).toBe(CSV_TEMPLATE);

    const result = await importUsersFromCsv(templateFile, { users, companies });
    expect(result.errors).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.created).toHaveLength(2);

    const ana = await auth.login('ana@example.com', 'secret123');
    expect(ana.name).toBe('Ana Perez');
    expect(ana.address).toBe('Av. Principal 101, Edif. Sol');
    expect(ana.role).toBe('passenger');
    expect(ana.companies).toEqual([{ id: eureka.id, name: 'Eureka' }]);

    const luis = await auth.login('luis@example.com', 'secret123');
    expect(luis.name).toBe('Luis Gomez');
    expect(luis.address).toBe('Calle 2 #45');
    expect(luis.role).toBe('passenger');
    expect(luis.companies).toEqual([{ id: eureka.id, name: 'Eureka' }]);
  });

  it('supports semicolon-delimited CSVs and case-insensitive matching', async () => {
    const { users, companies } = await setup();
    const csv = [
      'Email,Password,Name,Address,Companies',
      'ANA@test.dev,secret123,Ana,Calle 1,eureka',
    ].join('\n');

    const result = await importUsersFromCsv(csv, { users, companies });
    expect(result.errors).toEqual([]);
    expect(result.created.map((user) => [user.email, user.role, user.companies.map((c) => c.name)])).toEqual([
      ['ana@test.dev', 'passenger', ['Eureka']],
    ]);

    const excelCsv = [
      'email;password;name;address;company',
      'beto@test.dev;secret123;Beto;Av. 2, Casa 3;ACME',
    ].join('\r\n');
    const excelResult = await importUsersFromCsv(excelCsv, { users, companies });
    expect(excelResult.errors).toEqual([]);
    expect(excelResult.created).toHaveLength(1);
    expect(excelResult.created[0]?.role).toBe('passenger');
    expect(excelResult.created[0]?.address).toBe('Av. 2, Casa 3');
    expect(excelResult.created[0]?.companies.map((c) => c.name)).toEqual(['Acme']);
  });

  it('validates all rows upfront and creates no users if any row is invalid', async () => {
    const { users, companies } = await setup();
    const csv = [
      'email,password,name,address,company',
      'valid@test.dev,secret123,Valid User,Calle 1,Eureka',
      'not-an-email,short,, ,UnknownCo',
      'valid@test.dev,secret123,Duplicate,Calle 2,Eureka',
      'comma@test.dev,secret123,Bad,Av 1, Apt 2,Eureka',
    ].join('\n');

    const result = await importUsersFromCsv(csv, { users, companies });
    expect(result.created).toEqual([]);
    expect(await users.list()).toEqual([]);

    expect(result.errors).toEqual([
      {
        line: 3,
        email: 'not-an-email',
        messages: [
          'invalid email address',
          'password must be at least 8 characters',
          'name is required',
          'address is required',
          'unknown company "UnknownCo" (existing: Acme, Eureka)',
        ],
      },
      {
        line: 4,
        email: 'valid@test.dev',
        messages: ['duplicate email in CSV (first seen on line 2)'],
      },
      {
        line: 5,
        email: 'comma@test.dev',
        messages: [
          'expected 5 columns, found 6 (wrap values containing "," in double quotes)',
          'unknown company "Apt 2" (existing: Acme, Eureka)',
        ],
      },
    ]);
  });

  it('rejects existing emails by default, and skips them when skipExisting is true', async () => {
    const { users, companies, eureka } = await setup();
    await users.create({
      email: 'existing@test.dev',
      passwordHash: await hashPassword('secret123'),
      name: 'Existing',
      address: 'Calle 0',
      role: 'passenger',
      companyIds: [eureka.id],
    });

    const csv = [
      'email,password,name,address,company',
      'EXISTING@test.dev,secret123,Existing,Calle 0,Eureka',
      'new@test.dev,secret123,New User,Calle 2,Eureka',
    ].join('\n');

    const strict = await importUsersFromCsv(csv, { users, companies });
    expect(strict.created).toEqual([]);
    expect(strict.errors).toEqual([
      {
        line: 2,
        email: 'existing@test.dev',
        messages: ['email already exists (use --skip-existing to skip existing users)'],
      },
    ]);
    expect(await users.list()).toHaveLength(1);

    const lenient = await importUsersFromCsv(csv, { users, companies }, { skipExisting: true });
    expect(lenient.errors).toEqual([]);
    expect(lenient.skipped).toEqual([{ line: 2, email: 'existing@test.dev', reason: 'already_exists' }]);
    expect(lenient.created.map((u) => u.email)).toEqual(['new@test.dev']);
    expect(await users.list()).toHaveLength(2);
  });

  it('supports dryRun without writing any users', async () => {
    const { users, companies } = await setup();
    const result = await importUsersFromCsv(CSV_TEMPLATE, { users, companies }, { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.created).toEqual([]);
    expect(result.planned.map((u) => [u.email, u.company])).toEqual([
      ['ana@example.com', 'Eureka'],
      ['luis@example.com', 'Eureka'],
    ]);
    expect(await users.list()).toEqual([]);
  });

  it('rejects role column as well as empty, header-only, missing-column, and unknown-column CSVs', async () => {
    const { users, companies } = await setup();
    await expect(
      importUsersFromCsv('email,password,name,address,role,company\na@b.com,secret123,Ana,C1,driver,Eureka', {
        users,
        companies,
      }),
    ).rejects.toThrow(/Unknown CSV column\(s\): role/);
    await expect(importUsersFromCsv('   \n', { users, companies })).rejects.toThrow(/CSV file is empty/);
    await expect(importUsersFromCsv('email,password,name,address,company\n', { users, companies })).rejects.toThrow(
      /no user rows/,
    );
    await expect(importUsersFromCsv('email,name\na@b.com,Ana', { users, companies })).rejects.toThrow(
      /Missing required CSV column/,
    );
    await expect(
      importUsersFromCsv('email,password,name,address,company,extra\na@b.com,secret123,Ana,C1,Eureka,x', {
        users,
        companies,
      }),
    ).rejects.toThrow(/Unknown CSV column/);
  });
});
