import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keepAwakeUrl } from './keepAwake';

describe('keepAwakeUrl', () => {
  it('pings APP_URL/health in production', () => {
    assert.equal(keepAwakeUrl({ NODE_ENV: 'production', APP_URL: 'https://api.spiriment.com/' }), 'https://api.spiriment.com/health');
  });
  it('is off outside production, when disabled, or without a usable URL', () => {
    assert.equal(keepAwakeUrl({ NODE_ENV: 'development', APP_URL: 'https://api.spiriment.com' }), null);
    assert.equal(keepAwakeUrl({ NODE_ENV: 'production', APP_URL: 'https://x.com', KEEP_AWAKE: 'false' }), null);
    assert.equal(keepAwakeUrl({ NODE_ENV: 'production' }), null);
    assert.equal(keepAwakeUrl({ NODE_ENV: 'production', APP_URL: 'api.spiriment.com' }), null);
  });
  it('prefers KEEP_AWAKE_URL', () => {
    assert.equal(keepAwakeUrl({ NODE_ENV: 'production', APP_URL: 'https://a.com', KEEP_AWAKE_URL: 'https://b.com/health' }), 'https://b.com/health');
  });
});
