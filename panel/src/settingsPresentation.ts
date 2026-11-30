type Group = { id: string; title: string; leaves: Array<{id: string; title: string}> };
export function settingsChangeLabel(path: string[], catalogue: Group[]): string {
  const [section, key, id, kind, leaf] = path;
  if (section === 'capture') {
    const group = catalogue.find(g => g.id === id);
    if (group && kind === 'enabled') return `${group.title} · 整组采集`;
    if (group && kind === 'leaves') return `${group.title} · ${group.leaves.find(l => l.id === leaf)?.title ?? '细分采集'}`;
    return 'Hook 采集';
  }
  const fields: Record<string,string> = { enabled:'启用过滤', patterns:'匹配规则', on:'启用', paths:'隐藏路径', schemes:'隐藏 URL Scheme', images:'镜像关键词',
    hw_machine:'硬件型号', hw_model:'内部机型', os_version:'系统版本', device_name:'设备名称', idfv:'IDFV', idfa:'IDFA', maxEntries:'每类保留条数', maxFileBytes:'单文件大小上限' };
  if (section === 'noise') return `${key === 'crypto' ? '加解密噪声' : '系统噪声'} · ${fields[id] ?? '配置'}`;
  if (section === 'spoof') return `${({jb:'越狱痕迹隐藏', anti_debug:'反调试绕过', device:'设备信息伪装'} as Record<string,string>)[key] ?? '伪装'} · ${fields[id] ?? '配置'}`;
  if (section === 'logging') return `日志保留 · ${fields[key] ?? '配置'}`;
  return '应用配置';
}
export function compactDeviceLabel(device: {label:string; address:string; connectionName?:string}): string {
  if (device.connectionName) return device.label;
  try {
    const url = new URL(device.address);
    if (device.label.toLowerCase() !== url.host.toLowerCase()) return device.label;
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    if (['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return `本机 :${port}`;
    return url.host.length <= 17 ? url.host : `…${url.host.slice(-15)}`;
  } catch { return device.label; }
}
