import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { __setConfig, __resetConfig } from '../__mocks__/vscode';
import { maxEnvironment, sweepEnvironments, sweepEnvironmentsAsync } from '../methodEnvironments';

describe('sweepEnvironments', () => {
  beforeEach(() => {
    __resetConfig();
  });

  it('asks environment 0 alone when the setting is at its default', () => {
    const asked: number[] = [];
    expect(sweepEnvironments((env) => [asked.push(env) && env])).toEqual([0]);
    expect(asked).toEqual([0]);
  });

  it('treats the setting as a ceiling, not the one environment to ask about', () => {
    // A surface that passed it through as an environment id asked environment 3 alone and
    // answered nothing, since almost nothing is compiled above 0.
    __setConfig('gemstone', 'maxEnvironment', 3);
    const asked: number[] = [];
    sweepEnvironments((env) => {
      asked.push(env);
      return [];
    });
    expect(asked).toEqual([0, 1, 2, 3]);
  });

  it('returns the rows unfolded, in environment order, for the caller to dedupe', () => {
    __setConfig('gemstone', 'maxEnvironment', 1);
    expect(sweepEnvironments((env) => [`a${env}`, `b${env}`])).toEqual(['a0', 'b0', 'a1', 'b1']);
  });

  it('lets a throw out, so the caller decides whether one bad environment is fatal', () => {
    __setConfig('gemstone', 'maxEnvironment', 1);
    expect(() =>
      sweepEnvironments((env) => {
        if (env === 1) throw new Error('session busy');
        return [env];
      }),
    ).toThrow('session busy');
  });

  it('reads the ceiling once per sweep, not once per environment', () => {
    __setConfig('gemstone', 'maxEnvironment', 2);
    expect(maxEnvironment()).toBe(2);
    const asked: number[] = [];
    sweepEnvironments((env) => {
      __setConfig('gemstone', 'maxEnvironment', 0);
      asked.push(env);
      return [];
    });
    expect(asked).toEqual([0, 1, 2]);
  });
});

describe('sweepEnvironmentsAsync', () => {
  beforeEach(() => {
    __resetConfig();
  });

  it('asks each environment up to the ceiling, one at a time, in order', async () => {
    __setConfig('gemstone', 'maxEnvironment', 2);
    const events: string[] = [];
    const rows = await sweepEnvironmentsAsync(async (env) => {
      events.push(`start ${env}`);
      await Promise.resolve();
      events.push(`end ${env}`);
      return [env];
    });
    expect(rows).toEqual([0, 1, 2]);
    expect(events).toEqual(['start 0', 'end 0', 'start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('asks no further environment once cancelled, and keeps what was found', async () => {
    __setConfig('gemstone', 'maxEnvironment', 3);
    const token = { isCancellationRequested: false } as { isCancellationRequested: boolean };
    const asked: number[] = [];
    const rows = await sweepEnvironmentsAsync(async (env) => {
      asked.push(env);
      if (env === 1) token.isCancellationRequested = true;
      return [env];
    }, token as never);
    expect(asked).toEqual([0, 1]);
    expect(rows).toEqual([0, 1]);
  });

  it('lets a rejection out, as the blocking sweep lets a throw out', async () => {
    __setConfig('gemstone', 'maxEnvironment', 1);
    await expect(
      sweepEnvironmentsAsync(async (env) => {
        if (env === 1) throw new Error('session busy');
        return [env];
      }),
    ).rejects.toThrow('session busy');
  });
});

describe('sweepEnvironmentsAsync over a chosen list of environments', () => {
  beforeEach(() => {
    __resetConfig();
  });

  it('asks only the environments it is given, whatever the setting', async () => {
    __setConfig('gemstone', 'maxEnvironment', 3);
    const asked: number[] = [];
    await sweepEnvironmentsAsync(
      (env) => {
        asked.push(env);
        return Promise.resolve([]);
      },
      undefined,
      [0],
    );
    expect(asked).toEqual([0]);
  });
});
