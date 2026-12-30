export type MediaCategory = 'video' | 'audio' | 'stream' | 'segment' | 'subtitle';
export type MediaSource = 'network' | 'scan' | 'contextMenu';
export type AppLang = 'zh-CN' | 'en';
export type AppTheme = 'auto' | 'light' | 'dark';

export interface MediaSettings {
  enabled: boolean;
  onlyActiveTab: boolean;
  onlyActivePlayback: boolean;
  minSize: number;
  hideSegments: boolean;
  showBadge: boolean;
  soundEnabled: boolean;
  notifyEnabled?: boolean;
  lang: AppLang;
  theme: AppTheme;
  filenameTemplate: string;
  useFilenameTemplate?: boolean;
  autoRemuxToMp4?: boolean;
  targetContainer?: 'mp4' | 'original';
  transcodeToH264?: boolean;
  customExtensions: string[];
  ignoredHosts?: string[];
}

export interface MediaItem {
  id: string;
  url: string;
  filename: string;
  ext: string;
  category: MediaCategory;
  mime: string;
  size: number;
  duration?: number;
  resolution?: string;
  poster?: string;
  isBlob?: boolean;
  isPlaying?: boolean;
  isContextTarget?: boolean;
  alsoScanned?: boolean;
  domOrder?: number;
  referer: string;
  tabId?: number;
  tabTitle?: string;
  source: MediaSource;
  timestamp: number;
}

export interface MediaGroup {
  key: string;
  items: MediaItem[];
  firstSeen: number;
  lastSeen: number;
}

export interface M3u8Variant {
  url: string;
  bandwidth: number;
  resolution: string;
  codecs: string;
  audioUri: string;
  audioName: string;
}

export interface M3u8AudioMedia {
  groupId: string;
  name: string;
  language: string;
  isDefault: boolean;
  uri: string;
}

export interface M3u8SegmentKey {
  method: string;
  uri: string;
  iv: string;
}

export interface M3u8Segment {
  index: number;
  url: string;
  duration: number;
  key: M3u8SegmentKey | null;
}

export type ParsedM3u8 =
  | {
      type: 'master';
      url: string;
      variants: M3u8Variant[];
      audioMedia: M3u8AudioMedia[];
    }
  | {
      type: 'media';
      url: string;
      segments: M3u8Segment[];
      initMapUrl: string | null;
      initMapRange?: string | null;
      totalDuration: number;
      encrypted: boolean;
    };
