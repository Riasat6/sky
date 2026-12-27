import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSkyServer, type SkyServerHandle } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('disguise manifests & access code HTTP gate', () => {
  let tmpDir: string;
  let handle: SkyServerHandle;
  let baseUrl: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-man-'));
    const cfg = loadConfig({ ACCESS_CODE: '6034', DATA_DIR: tmpDir, PORT: '0' });
    handle = createSkyServer(cfg);
    const port = await handle.listen(0);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('dynamic_manifests_return_matching_disguise_metadata', async () => {
    const res = await fetch(`${baseUrl}/manifest-notes.webmanifest`);
    expect(res.status).toBe(200);
    const m = (await res.json()) as { name: string; start_url: string; icons: Array<{ src: string }> };
    expect(m.name).toBe('Notes');
    expect(m.start_url).toBe('/?icon=notes');
    expect(m.icons[0].src).toBe('/icons/notes-192.png');

    const bad = await fetch(`${baseUrl}/manifest-nonexistent.webmanifest`);
    expect(bad.status).toBe(404);
  });

  it('rate_limits_6th_wrong_access_code_on_register', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${baseUrl}/api/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accessCode: '0000', displayName: 'X', device: {} }),
      });
      expect(r.status).toBe(403);
    }
    const sixth = await fetch(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessCode: '6034', displayName: 'X', device: {} }),
    });
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
