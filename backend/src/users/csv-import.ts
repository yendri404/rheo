import { z } from 'zod';
import type { CompanyRepository, CompanyWithRoutes } from '../companies/company.ts';
import { AppError } from '../shared/app-error.ts';
import { hashPassword } from './password.ts';
import { normalizeEmail, type User, type UserRepository } from './user.ts';

export const CSV_HEADERS = ['email', 'password', 'name', 'address', 'company'] as const;

export const CSV_TEMPLATE = [
  CSV_HEADERS.join(','),
  'ana@example.com,secret123,Ana Perez,"Av. Principal 101, Edif. Sol",Eureka',
  'luis@example.com,secret123,Luis Gomez,Calle 2 #45,Eureka',
].join('\n') + '\n';

export type CsvRowError = {
  line: number;
  email?: string;
  messages: string[];
};

export type PlannedCsvUser = {
  line: number;
  email: string;
  name: string;
  address: string;
  company: string;
};

export type SkippedCsvUser = {
  line: number;
  email: string;
  reason: 'already_exists';
};

export type CsvImportOptions = {
  skipExisting?: boolean;
  dryRun?: boolean;
};

export type CsvImportResult = {
  dryRun: boolean;
  created: User[];
  planned: PlannedCsvUser[];
  skipped: SkippedCsvUser[];
  errors: CsvRowError[];
};

type ParsedRow = {
  line: number;
  cells: string[];
};

type ValidatedRow = PlannedCsvUser & {
  password: string;
  companyId: string;
};

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('invalid email address').max(254, 'email must be at most 254 characters'));
const passwordSchema = z
  .string()
  .min(8, 'password must be at least 8 characters')
  .max(200, 'password must be at most 200 characters');
const nameSchema = z.string().trim().min(1, 'name is required').max(100, 'name must be at most 100 characters');
const addressSchema = z.string().trim().min(1, 'address is required').max(300, 'address must be at most 300 characters');

const KNOWN_HEADERS = new Set(['email', 'password', 'name', 'address', 'company', 'companies']);

/**
 * Parses an RFC 4180 CSV string, handling UTF-8 BOM, quoted fields, escaped quotes (""),
 * embedded newlines, CRLF/LF line endings, and semicolon delimiters (common in Spanish Excel).
 */
export function parseCsv(input: string): { delimiter: ',' | ';'; rows: ParsedRow[] } {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const rows: ParsedRow[] = [];

  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldJustClosed = false;
  let line = 1;
  let rowStartLine = 1;
  let atFieldStart = true;

  const pushRow = () => {
    cells.push(field);
    if (cells.some((cell) => cell.trim() !== '')) {
      rows.push({ line: rowStartLine, cells });
    }
    cells = [];
    field = '';
    fieldJustClosed = false;
    atFieldStart = true;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          fieldJustClosed = true;
        }
      } else {
        if (ch === '\r') {
          if (text[i + 1] === '\n') i++;
          field += '\n';
          line++;
        } else if (ch === '\n') {
          field += '\n';
          line++;
        } else {
          field += ch;
        }
      }
      continue;
    }

    if (fieldJustClosed) {
      if (ch === delimiter) {
        cells.push(field);
        field = '';
        fieldJustClosed = false;
        atFieldStart = true;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        pushRow();
        line++;
        rowStartLine = line;
        continue;
      }
      if (ch === ' ' || ch === '\t') {
        continue;
      }
      throw new Error(`Invalid character "${ch}" after closing quote on line ${line}.`);
    }

    if (atFieldStart && ch === '"') {
      field = '';
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (ch === delimiter) {
      cells.push(field);
      field = '';
      atFieldStart = true;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
      line++;
      rowStartLine = line;
      continue;
    }

    if (atFieldStart && (ch === ' ' || ch === '\t')) {
      field += ch;
      continue;
    }

    field += ch;
    atFieldStart = false;
  }

  if (inQuotes) {
    throw new Error(`Unclosed quoted field starting on line ${rowStartLine}.`);
  }

  if (cells.length > 0 || field !== '') {
    pushRow();
  }

  return { delimiter, rows };
}

function detectDelimiter(text: string): ',' | ';' {
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === '\r' || ch === '\n')) {
      if (commas > 0 || semicolons > 0) break;
      continue;
    }
    if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
    }
  }

  return semicolons > 0 && commas === 0 ? ';' : ',';
}

type HeaderIndex = {
  email: number;
  password: number;
  name: number;
  address: number;
  company: number;
  columnCount: number;
};

function parseHeaders(headerRow: ParsedRow): HeaderIndex {
  const cells = [...headerRow.cells];
  while (cells.length > 0 && cells[cells.length - 1]!.trim() === '') {
    cells.pop();
  }

  const indexByName = new Map<string, number>();
  const unknown: string[] = [];

  for (let i = 0; i < cells.length; i++) {
    const raw = cells[i]!.trim();
    const key = raw.toLowerCase();
    if (!key) {
      throw new Error(`Empty column header at column ${i + 1} (line ${headerRow.line}).`);
    }
    if (!KNOWN_HEADERS.has(key)) {
      unknown.push(raw);
      continue;
    }
    const canonical = key === 'companies' ? 'company' : key;
    if (indexByName.has(canonical)) {
      throw new Error(`Duplicate column "${canonical}" in CSV header (line ${headerRow.line}).`);
    }
    indexByName.set(canonical, i);
  }

  if (unknown.length > 0) {
    throw new Error(
      `Unknown CSV column(s): ${unknown.join(', ')}. Expected columns: ${CSV_HEADERS.join(', ')}.`,
    );
  }

  const missing = CSV_HEADERS.filter((col) => !indexByName.has(col));
  if (missing.length > 0) {
    throw new Error(
      `Missing required CSV column(s): ${missing.join(', ')}. Expected columns: ${CSV_HEADERS.join(', ')}.`,
    );
  }

  return {
    email: indexByName.get('email')!,
    password: indexByName.get('password')!,
    name: indexByName.get('name')!,
    address: indexByName.get('address')!,
    company: indexByName.get('company')!,
    columnCount: cells.length,
  };
}

/**
 * Validates every row of a passenger CSV against existing companies and users before writing anything.
 * All imported users are created as passengers (drivers are managed by administrators).
 * If any row fails validation, no users are created and all row errors are returned.
 */
export async function importUsersFromCsv(
  csvContent: string,
  deps: { users: UserRepository; companies: CompanyRepository },
  options: CsvImportOptions = {},
): Promise<CsvImportResult> {
  const skipExisting = options.skipExisting ?? false;
  const dryRun = options.dryRun ?? false;

  const { delimiter, rows } = parseCsv(csvContent);
  if (rows.length === 0) {
    throw new Error('CSV file is empty.');
  }

  const headers = parseHeaders(rows[0]!);
  const dataRows = rows.slice(1);
  if (dataRows.length === 0) {
    throw new Error('CSV file has no user rows.');
  }

  const allCompanies = await deps.companies.list();
  const companyByLowerName = new Map<string, CompanyWithRoutes>(
    allCompanies.map((company) => [company.name.toLowerCase(), company]),
  );
  const existingCompanyNames = allCompanies.map((company) => company.name).join(', ') || 'none';

  const existingEmails = new Set((await deps.users.list()).map((user) => normalizeEmail(user.email)));
  const seenEmailsInCsv = new Map<string, number>();

  const validated: ValidatedRow[] = [];
  const skipped: SkippedCsvUser[] = [];
  const errors: CsvRowError[] = [];

  for (const row of dataRows) {
    const messages: string[] = [];

    const extraCells = row.cells.slice(headers.columnCount).filter((cell) => cell.trim() !== '');
    if (extraCells.length > 0) {
      messages.push(
        `expected ${headers.columnCount} columns, found ${row.cells.length} (wrap values containing "${delimiter}" in double quotes)`,
      );
    }

    const cell = (index: number): string => row.cells[index] ?? '';

    const rawEmail = cell(headers.email);
    const parsedEmail = emailSchema.safeParse(rawEmail);
    const normalizedEmail = parsedEmail.success ? parsedEmail.data : undefined;
    if (!parsedEmail.success) {
      messages.push(parsedEmail.error.issues[0]?.message ?? 'invalid email address');
    }

    if (normalizedEmail) {
      const firstSeenLine = seenEmailsInCsv.get(normalizedEmail);
      if (firstSeenLine !== undefined) {
        messages.push(`duplicate email in CSV (first seen on line ${firstSeenLine})`);
      } else {
        seenEmailsInCsv.set(normalizedEmail, row.line);
      }

      if (existingEmails.has(normalizedEmail)) {
        if (skipExisting && messages.length === 0) {
          skipped.push({ line: row.line, email: normalizedEmail, reason: 'already_exists' });
          continue;
        }
        if (!skipExisting) {
          messages.push('email already exists (use --skip-existing to skip existing users)');
        }
      }
    }

    const parsedPassword = passwordSchema.safeParse(cell(headers.password));
    if (!parsedPassword.success) {
      messages.push(parsedPassword.error.issues[0]?.message ?? 'invalid password');
    }

    const parsedName = nameSchema.safeParse(cell(headers.name));
    if (!parsedName.success) {
      messages.push(parsedName.error.issues[0]?.message ?? 'invalid name');
    }

    const parsedAddress = addressSchema.safeParse(cell(headers.address));
    if (!parsedAddress.success) {
      messages.push(parsedAddress.error.issues[0]?.message ?? 'invalid address');
    }

    const companyName = cell(headers.company).trim();
    let resolvedCompany: CompanyWithRoutes | undefined;
    if (!companyName) {
      messages.push('company is required');
    } else {
      resolvedCompany = companyByLowerName.get(companyName.toLowerCase());
      if (!resolvedCompany) {
        messages.push(`unknown company "${companyName}" (existing: ${existingCompanyNames})`);
      }
    }

    if (messages.length > 0) {
      errors.push({
        line: row.line,
        email: normalizedEmail ?? (rawEmail.trim() || undefined),
        messages,
      });
      continue;
    }

    validated.push({
      line: row.line,
      email: normalizedEmail!,
      password: parsedPassword.data!,
      name: parsedName.data!,
      address: parsedAddress.data!,
      company: resolvedCompany!.name,
      companyId: resolvedCompany!.id,
    });
  }

  if (errors.length > 0) {
    return { dryRun, created: [], planned: [], skipped, errors };
  }

  const planned: PlannedCsvUser[] = validated.map(({ password: _password, companyId: _id, ...summary }) => summary);

  if (dryRun) {
    return { dryRun, created: [], planned, skipped, errors: [] };
  }

  const created: User[] = [];
  for (const row of validated) {
    try {
      const user = await deps.users.create({
        email: row.email,
        passwordHash: await hashPassword(row.password),
        name: row.name,
        address: row.address,
        role: 'passenger',
        companyIds: [row.companyId],
      });
      created.push(user);
    } catch (error) {
      if (skipExisting && error instanceof AppError && error.code === 'EMAIL_TAKEN') {
        skipped.push({ line: row.line, email: row.email, reason: 'already_exists' });
        continue;
      }
      throw error;
    }
  }

  return { dryRun, created, planned, skipped, errors: [] };
}
