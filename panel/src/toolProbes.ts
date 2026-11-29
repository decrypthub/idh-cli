import type { DhEvent } from './api';

/** Content-based grouping, NOT proof that the caller is IDH. Never drop/export-filter these records. */
export function isToolRelatedProbe(event: DhEvent): boolean {
  const algorithm = (event.algorithm ?? '').toLowerCase(), detail = event.detail ?? '';
  if (event.category === 6 && algorithm === 'socket' && event.operation === 'connect')
    return /^fd=\d+ (?:127\.0\.0\.1|\[::1\]):8088(?:\s|$)/.test(detail);
  if (![4, 5].includes(event.category) || !['access','stat','lstat','open','openat'].includes(algorithm)) return false;
  return ['/var/jb/usr/lib/IOSDecryptHub/config', '/private/var/db/idhjd-v1', '/var/db/idhjd-v1',
    '/rootfs/private/var/db/idhjd-v1'].some(path => detail === path || detail.startsWith(path + '/'));
}
