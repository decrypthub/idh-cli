import type { DhEvent } from './api';
type SemanticEvent = Pick<DhEvent, 'category' | 'algorithm' | 'operation'>;
/** Current native PBKDF producer deliberately uses Other(8); preserve raw category, classify its actual derive operation. */
export const isKdfEvent = (e: SemanticEvent) => e.category === 8 && /^PBKDF2-/i.test(e.algorithm ?? '') && /^derive\b/i.test(e.operation ?? '');
export const isCryptoEvent = (e: SemanticEvent) => (e.category >= 0 && e.category <= 3) || isKdfEvent(e);
export function eventDataLabels(e: SemanticEvent): { input: string; output: string } {
  if (e.category !== 6) return { input: '输入', output: '输出' };
  if ((e.algorithm ?? '').toUpperCase() === 'HTTP') return { input: '请求', output: '响应' };
  const op=e.operation ?? '';
  return { input: /send|write/i.test(op) ? '发送' : /recv|read|receive/i.test(op) ? '接收' : '输入', output: '输出' };
}
