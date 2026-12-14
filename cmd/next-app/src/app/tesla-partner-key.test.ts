import { describe, it, expect } from 'vitest';
import { createPublicKey } from 'node:crypto';
import { PWUSAGE_TESLA_PUBLIC_KEY } from '@/lib/tesla-public-keys/pwusage';

// Tesla fetches this key at https://<domain>/.well-known/appspecific/com.tesla.3p.public-key.pem
// when registering the partner account (and when pairing virtual keys).
describe('Tesla partner public key', () => {
  it('is an EC P-256 public key', () => {
    const key = createPublicKey(PWUSAGE_TESLA_PUBLIC_KEY);

    expect(key.type).toBe('public');
    expect(key.asymmetricKeyType).toBe('ec');
    expect(key.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
  });
});
