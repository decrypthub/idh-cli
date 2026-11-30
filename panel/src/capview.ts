import { isCryptoEvent } from './eventSemantics.ts';
// 事件 → 视图模型。iOS 原生语义：category 数字是服务端真源，算法/操作直接用 agent 上报字符串。
import type { DhEvent } from './api';
import { panelDisplay } from './store';

export type CatKey = 'digest' | 'hmac' | 'sym' | 'asym' | 'file' | 'sys' | 'net' | 'keychain' | 'other';
export const CATLABEL: Record<CatKey, string> = {
  digest: '摘要', hmac: 'HMAC', sym: '对称', asym: '非对称',
  file: '文件读写', sys: '系统', net: '网络', keychain: 'Keychain', other: '其它',
};

// category 数字直接映射，不猜测。0 摘要 1 HMAC 2 对称 3 非对称 4 文件 5 系统 6 网络 7 Keychain 8 其他
const CAT_BY_INDEX: CatKey[] = ['digest', 'hmac', 'sym', 'asym', 'file', 'sys', 'net', 'keychain', 'other'];
export function catClass(e: DhEvent): CatKey {
  return CAT_BY_INDEX[e.category] ?? 'other';
}

/** Names come from the same native top-level fields used by detail headings, never detail heuristics. */
export function nativeEventTitle(e: DhEvent): { text: string; source: 'algorithm' | 'operation' | 'missing' } {
  const algorithm = typeof e.algorithm === 'string' ? e.algorithm.trim() : '';
  const operation = typeof e.operation === 'string' ? e.operation.trim() : '';
  return algorithm ? {text:algorithm,source:'algorithm'} : operation ? {text:operation,source:'operation'} : {text:'未记录名称',source:'missing'};
}

export interface CryptoView {
  title: string; direction: string; hook: string; show: boolean;
  preview: string; hasKey: boolean; sizeLabel: string; titleSource: 'algorithm' | 'operation' | 'missing';
}

const DIRECTIONS: Array<[RegExp, string]> = [
  [/^(encrypt|seal)/i, '加密'], [/^(decrypt|open)/i, '解密'],
  [/^sign/i, '签名'], [/^verify/i, '验签'],
  [/^(digest|hash|final|update)/i, '哈希'],
  [/^(mac|hmac)/i, '认证'],
  [/^(derive|kdf)/i, '密钥派生'],
  [/^(wrap)/i, '密钥包装'], [/^(unwrap)/i, '密钥解包'],
  [/^(generate|random)/i, '随机数'],
];

function directionOf(op: string): string {
  for (const [re, label] of DIRECTIONS) if (re.test(op)) return label;
  return '';
}

// 加密事件展示：优先保留算法名；仅有 operation 时明确标为调用，不推测算法。方向由 operation 推导。
// 不做 Android 式的 API 名猜测；agent 上报什么就显示什么。
export function cryptoView(e: DhEvent): CryptoView {
  const algo = (e.algorithm || '').trim();
  const op = (e.operation || '').trim();
  const lengths = captureLengths(e);
  const compact = (length: CaptureLength) => length.bytes == null ? '' : `${length.bytes} B${length.truncated ? ' 截断' : length.inconsistent ? '（长度不一致）' : ''}`;
  const input = compact(lengths.input), output = compact(lengths.output);
  return {
    title: algo || (op ? `调用 · ${op}` : '未记录算法/调用'),
    titleSource: algo ? 'algorithm' : op ? 'operation' : 'missing',
    direction: directionOf(op),
    hook: op,
    show: true,
    preview: inputContentPreview(e),
    hasKey: !!(e.keyLen || e.keyHex),
    sizeLabel: input && output ? `${input} → ${output}` : input || output,
  };
}

export interface CaptureLength { bytes?: number; captured?: number; truncated: boolean; inconsistent: boolean }
function captureLength(reported: unknown, hex: unknown): CaptureLength {
  const declared = typeof reported === 'number' && Number.isSafeInteger(reported) && reported >= 0 ? reported : undefined;
  const captured = typeof hex === 'string' && /^(?:[a-f\d]{2})*$/i.test(hex) ? hex.length / 2 : undefined;
  return { bytes: declared ?? captured, captured,
    truncated: declared !== undefined && captured !== undefined && captured < declared,
    inconsistent: declared !== undefined && captured !== undefined && captured > declared };
}
export function captureLengths(e: DhEvent) {
  return { input: captureLength(e.inLen, e.inputHex), output: captureLength(e.outLen, e.outputHex) };
}
/** Match the reference's input-first rows; metadata and output are never substituted for input. */
export function inputContentPreview(e: DhEvent): string {
  const hex = e.inputHex;
  if (typeof hex !== 'string' || !hex.length || !/^(?:[a-f\d]{2})*$/i.test(hex)) return '';
  const clipped = hex.length > 512, missing = typeof e.inLen === 'number' && e.inLen > hex.length / 2;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(hex.slice(0, 512).match(/../g) ?? [], p => parseInt(p, 16)), { stream: clipped });
    if (text.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) {
      const chars = Array.from(text.replace(/\s+/g, ' '));
      return chars.slice(0, 100).join('') + (clipped || missing || chars.length > 100 ? '…' : '');
    }
  } catch { /* Binary and invalid UTF-8 remain byte previews, never replacement characters. */ }
  return 'HEX ' + (hex.slice(0, 64).match(/../g) ?? []).join(' ').toLowerCase() + (hex.length > 64 || missing ? '…' : '');
}
export function capturePreviewPlaceholder(e: DhEvent): string {
  const input = captureLengths(e).input;
  return input.bytes === 0 && input.captured === 0 ? '空输入' : '无可用输入预览';
}
function recordedFields(e: DhEvent): Record<string, unknown> {
  const raw = e.detail || '';
  try { const value = JSON.parse(raw); if (value && typeof value === 'object' && !Array.isArray(value)) return value; } catch { /* Native text metadata remains text. */ }
  return Object.fromEntries(raw.split('\t').map(part => { const i = part.indexOf('='); return i > 0 ? [part.slice(0, i), part.slice(i + 1)] : ['', '']; }).filter(([key]) => key));
}
const evidenceText = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
export function systemRow(e: DhEvent): { method: string; object: string; result: string } {
  if (e.category === 6) return { method: nativeEventTitle(e).text, object: inputContentPreview(e) || e.detail || '', result: e.operation || '' };
  const fields = recordedFields(e), text = evidenceText;
  const method = nativeEventTitle(e).text;
  const object = text(fields.path) || text(fields.arg) || text(fields.name) || e.detail || inputContentPreview(e);
  const result = fields.error !== undefined ? '异常：' + text(fields.error) : fields.ret !== undefined ? '返回 ' + text(fields.ret) : fields.result !== undefined ? '结果 ' + text(fields.result) : (e.algorithm ? e.operation || '' : '');
  return { method, object, result };
}
export function rowLens(e: DhEvent): string {
  if ([4, 5, 7].includes(e.category)) return systemRow(e).object || '未记录对象';
  if (e.category === 6) return inputContentPreview(e) || e.detail || '未记录网络内容';
  return cryptoView(e).sizeLabel;
}

export function fmtTime(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const clock = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  if (panelDisplay.time === 'date') return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${clock}`;
  return clock;
}

export function fmtSize(n?: number): string {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
