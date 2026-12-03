import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';

function key(raw: string) {
  if (!/^[a-fA-F0-9]{64}$/.test(raw)) throw new Error('PostgreSQL encryption key must contain 32 bytes in hex');
  return Buffer.from(raw, 'hex');
}
/** Bind encrypted credentials to both application and connection to prevent copying envelopes. */
export function encryptPostgresSecret(secret: string, encryptionKey: string, appId: string, connectionId: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(encryptionKey), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([appId, connectionId])));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}
export function decryptPostgresSecret(envelope: string, encryptionKey: string, appId: string, connectionId: string) {
  try {
    const [version, iv, tag, ciphertext, extra] = envelope.split('.');
    if (version !== 'v1' || extra !== undefined || !iv || !tag || ciphertext === undefined) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key(encryptionKey), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(JSON.stringify([appId, connectionId])));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  } catch { throw new Error('Cannot decrypt PostgreSQL credentials'); }
}
