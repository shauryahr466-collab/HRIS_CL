import type { DeviceAdapter, DeviceRow } from './types';
import { zkPullAdapter } from './zkPull';
import { pushAdapter } from './pushAdapter';
import { simulatorAdapter } from './simulator';

export function adapterFor(device: DeviceRow): DeviceAdapter {
  switch (device.protocol) {
    case 'push':
      return pushAdapter;
    case 'simulator':
      return simulatorAdapter;
    case 'pull':
    default:
      return zkPullAdapter;
  }
}

export function protocolLabel(protocol: string): string {
  if (protocol === 'push') return 'ADMS / PUSH (device connects to server)';
  if (protocol === 'simulator') return 'Simulator (TEST MODE)';
  return 'Pull over LAN (ZK protocol, port 4370)';
}
