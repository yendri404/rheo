import { describe, expect, it, vi } from 'vitest';
import { InMemoryCompanyRepository } from '../src/infrastructure/memory/in-memory-company-repository.ts';
import { InMemoryUserRepository } from '../src/infrastructure/memory/in-memory-user-repository.ts';
import { DailyReminderScheduler, shouldFireDailyReminder } from '../src/notifications/daily-reminder.ts';

describe('shouldFireDailyReminder', () => {
  it('fires once at 06:30 in America/Caracas (UTC-4 = 10:30 UTC)', () => {
    const at630 = new Date('2026-12-02T10:30:15.000Z');
    const first = shouldFireDailyReminder(at630, '06:30', 'America/Caracas', null);
    expect(first).toBe('2026-12-02');
    // Second check in the same minute does not fire again.
    expect(shouldFireDailyReminder(new Date('2026-12-02T10:30:45.000Z'), '06:30', 'America/Caracas', first)).toBeNull();
  });

  it('does not fire at other times and fires again the next day', () => {
    expect(shouldFireDailyReminder(new Date('2026-12-02T10:29:59.000Z'), '06:30', 'America/Caracas', null)).toBeNull();
    expect(shouldFireDailyReminder(new Date('2026-12-03T10:30:00.000Z'), '06:30', 'America/Caracas', '2026-12-02')).toBe(
      '2026-12-03',
    );
  });
});

describe('DailyReminderScheduler', () => {
  it('sends the 6:30 AM reminder to all users with a push token once per day', async () => {
    const companies = new InMemoryCompanyRepository();
    const company = await companies.create('Acme', []);
    const users = new InMemoryUserRepository(companies);
    const ana = await users.create({
      email: 'ana@test.dev',
      name: 'Ana',
      address: '',
      role: 'passenger',
      passwordHash: 'hash',
      companyIds: [company.id],
    });
    const driver = await users.create({
      email: 'driver@test.dev',
      name: 'Carlos',
      address: '',
      role: 'driver',
      passwordHash: 'hash',
      companyIds: [company.id],
    });
    await users.setPushToken(ana.id, 'webpush:{"endpoint":"https://push.example/1","keys":{"p256dh":"a","auth":"b"}}');
    await users.setPushToken(driver.id, 'ExponentPushToken[abc]');

    const send = vi.fn(async (_tokens: string[], _payload: unknown) => {});
    const scheduler = new DailyReminderScheduler({ users, sender: { send }, targetTime: '06:30', timeZone: 'America/Caracas' });

    expect(await scheduler.tick(new Date('2026-12-02T10:29:00.000Z'))).toBe(false);
    expect(send).not.toHaveBeenCalled();

    expect(await scheduler.tick(new Date('2026-12-02T10:30:05.000Z'))).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toHaveLength(2);

    expect(await scheduler.tick(new Date('2026-12-02T10:30:40.000Z'))).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
