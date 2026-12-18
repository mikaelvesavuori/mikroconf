import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/errors/index.js';
import { MikroConf } from '../../src/MikroConf.js';

const GLOBAL_KEY = 'pollutedByMikroConf';

const pristine = (): boolean => (({}) as any)[GLOBAL_KEY] === undefined;

let tempFiles: string[] = [];

function createTempFile(content: string): string {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'config-test-'));
  const filePath = path.join(tempDir, 'config.json');
  writeFileSync(filePath, content);
  return filePath;
}

afterEach(() => {
  tempFiles.forEach((file) => {
    try {
      unlinkSync(file);
      rmdirSync(path.dirname(file));
    } catch (error) {
      console.error(`Error cleaning up test files: ${error}`);
    }
  });
  tempFiles = [];
});

describe('Prototype pollution resistance', () => {
  test('It should ignore __proto__ keys from a JSON config file', () => {
    const configPath = createTempFile(
      `{"__proto__": {"${GLOBAL_KEY}": "yes"}, "server": {"port": 1234}}`
    );
    tempFiles.push(configPath);

    const config = new MikroConf({ configFilePath: configPath });

    expect(pristine()).toBe(true);
    expect(config.getValue('server.port')).toBe(1234);
    expect(Object.keys(config.get())).not.toContain('__proto__');
  });

  test('It should ignore nested __proto__ keys from a JSON config file', () => {
    const configPath = createTempFile(
      `{"server": {"__proto__": {"${GLOBAL_KEY}": "yes"}, "port": 1234}}`
    );
    tempFiles.push(configPath);

    const config = new MikroConf({ configFilePath: configPath });

    expect(pristine()).toBe(true);
    expect(config.getValue('server.port')).toBe(1234);
  });

  test('It should ignore constructor/prototype gadgets from a JSON config file', () => {
    const configPath = createTempFile(`{"constructor": {"prototype": {"${GLOBAL_KEY}": "yes"}}}`);
    tempFiles.push(configPath);

    const config = new MikroConf({ configFilePath: configPath });

    expect(pristine()).toBe(true);
    expect(Object.keys(config.get())).not.toContain('constructor');
  });

  test('It should ignore __proto__ keys in a directly passed config object', () => {
    const hostile = JSON.parse(`{"__proto__": {"${GLOBAL_KEY}": "yes"}}`);

    const config = new MikroConf({ config: hostile });

    expect(pristine()).toBe(true);
    expect(Object.keys(config.get())).not.toContain('__proto__');
  });

  test('It should not merge inherited enumerable properties of a source object', () => {
    const proto = { [GLOBAL_KEY]: 'yes' as string | undefined };
    const source = Object.create(proto);
    source.own = 'mine';

    const config = new MikroConf({ config: source });

    expect(config.getValue('own')).toBe('mine');
    expect(config.getValue(GLOBAL_KEY)).toBeUndefined();
    expect(pristine()).toBe(true);
  });

  test('It should refuse to setValue a __proto__ path', () => {
    const config = new MikroConf({});

    expect(() => config.setValue(`__proto__.${GLOBAL_KEY}`, 'yes')).toThrow(ValidationError);
    expect(pristine()).toBe(true);
  });

  test('It should refuse to setValue a nested constructor.prototype path', () => {
    const config = new MikroConf({});

    expect(() => config.setValue(`server.constructor.prototype.${GLOBAL_KEY}`, 'yes')).toThrow(
      ValidationError
    );
    expect(pristine()).toBe(true);
  });

  test('It should refuse to setValue a prototype path', () => {
    const config = new MikroConf({});

    expect(() => config.setValue('a.prototype.b', 'x')).toThrow(ValidationError);
    expect(pristine()).toBe(true);
  });

  test('It should return undefined for unsafe getValue paths', () => {
    const config = new MikroConf({ config: { server: { port: 3000 } } });

    expect(config.getValue('__proto__.polluted', 'fallback')).toBe('fallback');
    expect(config.getValue('constructor.prototype.x')).toBeUndefined();
    expect(config.getValue('server.port')).toBe(3000);
  });
});
