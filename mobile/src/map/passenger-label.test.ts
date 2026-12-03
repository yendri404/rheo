import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPassengerLabels } from './passenger-label.ts';

describe('buildPassengerLabels', () => {
  it('uses first names when every waiting passenger has a distinct first name', () => {
    const labels = buildPassengerLabels([
      { userId: '1', name: 'Carlos Pérez' },
      { userId: '2', name: 'Ana María Ruiz' },
      { userId: '3', name: 'Luis' },
    ]);
    assert.deepEqual(labels, {
      '1': 'Carlos',
      '2': 'Ana',
      '3': 'Luis',
    });
  });

  it('disambiguates duplicate first names with the second word initial (accent- and case-insensitive)', () => {
    const labels = buildPassengerLabels([
      { userId: '1', name: '  José  Díaz ' },
      { userId: '2', name: 'jose mora' },
      { userId: '3', name: 'Elena Vargas' },
    ]);
    assert.deepEqual(labels, {
      '1': 'José D.',
      '2': 'jose M.',
      '3': 'Elena',
    });
  });

  it('uses the full second word when both first name and second initial collide', () => {
    const labels = buildPassengerLabels([
      { userId: '1', name: 'María González' },
      { userId: '2', name: 'María Gómez' },
      { userId: '3', name: 'María López' },
    ]);
    assert.deepEqual(labels, {
      '1': 'María González',
      '2': 'María Gómez',
      '3': 'María L.',
    });
  });

  it('handles blank or single-word names gracefully', () => {
    const labels = buildPassengerLabels([
      { userId: '1', name: '   ' },
      { userId: '2', name: 'Sofía' },
      { userId: '3', name: 'Sofía Castro' },
    ]);
    assert.deepEqual(labels, {
      '1': 'Pasajero',
      '2': 'Sofía',
      '3': 'Sofía C.',
    });
  });
});
