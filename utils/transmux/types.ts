export interface Transmuxer {
  id: string;
  canHandle: (bytes: Uint8Array) => boolean;
  transmuxToMp4: (bytes: Uint8Array, onStatus?: (status: string) => void) => Blob;
}
