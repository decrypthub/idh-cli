import { isCryptoEvent } from './eventSemantics.ts';
import type { DhEvent } from './api';
import { recordVisible } from './observations.ts';
export type EventBoard = 'crypto' | 'system' | 'net' | 'keychain';
export interface EventFilterSnapshot {
  board: EventBoard; q: string; min: number | null; max: number | null; category: number;
  systemKind: string; fromMs: number | null; toMs: number | null;
  protocol: string; operation: string; peer: string; hiddenKeys: string[]; clearedSeqs: number[];
}
export const NETWORK_PROTOCOLS = [
  { value: '', label: '全部协议/入口' }, { value: 'http-family', label: 'HTTP(S)' },
  { value: 'http', label: 'HTTP URL' }, { value: 'https', label: 'HTTPS URL' },
  { value: 'websocket', label: 'WebSocket' }, { value: 'tls', label: 'TLS' },
  { value: 'socket', label: 'Socket' }, { value: 'dns', label: 'DNS' },
  { value: 'network', label: 'Network.framework' }, { value: 'unknown', label: '未识别' },
];
export interface NetworkFacts { channel: string; scheme: string | null; host: string | null; peer: string | null }
/** Parse only the actual metadata shapes emitted by hook_network.m, never body/preview URLs. */
export function networkFacts(c: DhEvent): NetworkFacts {
  const empty: NetworkFacts = { channel: 'unknown', scheme: null, host: null, peer: null };
  if (c.category !== 6) return empty;
  const algorithm = (c.algorithm || '').toUpperCase();
  const channel = algorithm === 'HTTP' ? 'http-family' : algorithm === 'WS' ? 'websocket' :
    ['TLS', 'TLS-ST', 'TLS-NW'].includes(algorithm) ? 'tls' : algorithm === 'SOCKET' ? 'socket' :
    algorithm === 'DNS' ? 'dns' : algorithm === 'NW' ? 'network' : 'unknown';
  const facts = { ...empty, channel }, detail = (c.detail || '').slice(0, 4096);
  let url = '';
  if (channel === 'http-family') url = detail.match(/^[!#$%&'*+.^_`|~\w-]{1,32}\s+(https?:\/\/[^\s\x1e]*)/i)?.[1] || '';
  if (channel === 'websocket') url = detail.match(/^(wss?:\/\/[^\s\x1e]*)/i)?.[1] || '';
  if (url) {
    facts.scheme = url.split(':', 1)[0].toLowerCase();
    // Without an authority terminator a clipped host must not be presented as complete.
    const suffix = detail.slice(detail.indexOf(url));
    const authority = suffix.match(/^[a-z]+:\/\/([^\s/?#\x1e]+)(?=[\s/?#\x1e])/i)?.[1];
    if (authority) try {
      const parsed = new URL(url), bare = authority.slice(authority.lastIndexOf('@') + 1);
      const port = bare.match(/:(\d{1,5})$/)?.[1];
      facts.host = parsed.hostname.toLowerCase(); facts.peer = facts.host + (port ? ':' + port : '');
    } catch { /* Malformed/clipped metadata is not a host. */ }
  } else if (channel === 'socket') {
    const peer = detail.match(/^fd=\d+\s+(\[[^\]\s]+\]|[^\s:]+):(\d{1,5})(?=\s|$)/);
    if (peer && Number(peer[2]) <= 65535) { facts.host = peer[1].toLowerCase(); facts.peer = facts.host + ':' + peer[2]; }
  } else if (channel === 'dns') {
    // Native getaddrinfo emits "node [service] rc=N", not "node=...".
    const node = detail.match(/^([A-Za-z0-9_.:\[\]-]+)(?:\s+[^\s]+)?\s+rc=-?\d+$/)?.[1];
    if (node) { facts.host = node.toLowerCase(); facts.peer = facts.host; }
  } else if (channel === 'tls') {
    // Only the native SNI operation has a hostname: "fd=N [peer] host" / "conn=0x... host".
    // A detail at the native 220-character cap may end in a clipped hostname.
    const sni = c.operation === 'sni' && detail.length < 220 ? detail.match(
      /^(?:fd=\d+(?:\s+(?:\[[0-9a-f:]+\]|[0-9a-f:.]+):\d+)?|conn=0x[0-9a-f]+)\s+([A-Za-z0-9_.-]+)$/i)?.[1] : undefined;
    if (sni) { facts.host = sni.toLowerCase(); facts.peer = facts.host; }
  }
  return facts;
}
export function networkMatches(c: DhEvent, filter: Pick<EventFilterSnapshot, 'protocol' | 'operation' | 'peer'>): boolean {
  const facts = networkFacts(c);
  if (filter.protocol && (filter.protocol === 'http' || filter.protocol === 'https'
      ? facts.scheme !== filter.protocol : facts.channel !== filter.protocol)) return false;
  if (filter.operation && (c.operation || '') !== filter.operation) return false;
  const needle = filter.peer.trim().toLowerCase();
  return !needle || [facts.host, facts.peer].some(value => value?.includes(needle));
}
export function eventFilterError(f: EventFilterSnapshot): string {
  if (f.min !== null && f.max !== null && f.min > f.max) return '最小输入大小不能大于最大值';
  if (f.fromMs !== null && f.toMs !== null && f.fromMs > f.toMs) return '开始时间不能晚于结束时间';
  return '';
}
export function eventInBoard(c: DhEvent, f: EventFilterSnapshot): boolean {
  if (f.board === 'crypto') return isCryptoEvent(c) && (f.category < 0 || c.category === f.category);
  if (f.board === 'system') return (c.category === 4 || c.category === 5) &&
    (f.systemKind === 'all' || c.category === (f.systemKind === 'file' ? 4 : 5));
  return c.category === (f.board === 'net' ? 6 : 7);
}
export function eventMatcher(f: EventFilterSnapshot, includeHidden = true, searchText?: (c: DhEvent) => string): (c: DhEvent) => boolean {
  const hidden = new Set(f.hiddenKeys), cleared = new Set(f.clearedSeqs), q = f.q.trim().toLowerCase(), invalid = eventFilterError(f);
  return c => {
    if (invalid || !eventInBoard(c, f) || cleared.has(c.seq) || (includeHidden && !recordVisible(c, hidden))) return false;
    if (f.fromMs !== null && c.timeMs < f.fromMs || f.toMs !== null && c.timeMs > f.toMs) return false;
    if (f.min !== null && (c.inLen ?? 0) < f.min || f.max !== null && (c.inLen ?? 0) > f.max) return false;
    if (f.board === 'net' && !networkMatches(c, f)) return false;
    if (!q) return true;
    if (/^#\d+$/.test(q)) return String(c.seq) === q.slice(1);
    const text = searchText ? searchText(c) : [c.algorithm, c.operation, c.detail, c.preview].filter(Boolean).join(' ');
    return text.toLowerCase().includes(q);
  };
}
