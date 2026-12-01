export type TunnelStatus =
  | { state: 'idle' | 'starting' }
  | { state: 'active'; url: string }
  | { state: 'failed'; message: string };

export interface TunnelProvider {
  start(localPort: number): Promise<{ url: string; close(): Promise<void> }>;
  getUrl(): string | null;
  getStatus(): TunnelStatus;
}
