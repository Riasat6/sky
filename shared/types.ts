export type IconPresetId =
  | 'sky'
  | 'notes'
  | 'calculator'
  | 'weather'
  | 'calendar'
  | 'dot';

export interface IconPresetMeta {
  id: IconPresetId;
  label: string;
  shortName: string;
  themeColor: string;
  bgColor: string;
  description: string;
}

export const ICON_PRESETS: Record<IconPresetId, IconPresetMeta> = {
  sky: {
    id: 'sky',
    label: 'Sky',
    shortName: 'Sky',
    themeColor: '#2F9CE4',
    bgColor: '#F4FAFF',
    description: 'Soft cloud on light sky blue',
  },
  notes: {
    id: 'notes',
    label: 'Notes',
    shortName: 'Notes',
    themeColor: '#5B9BD5',
    bgColor: '#F7FBFF',
    description: 'Minimal lined notepad icon',
  },
  calculator: {
    id: 'calculator',
    label: 'Calculator',
    shortName: 'Calc',
    themeColor: '#3A7CA5',
    bgColor: '#F2F7FB',
    description: 'Simple 4-key calculator icon',
  },
  weather: {
    id: 'weather',
    label: 'Weather',
    shortName: 'Weather',
    themeColor: '#4BA3E3',
    bgColor: '#F0F8FF',
    description: 'Sun peeking behind a light cloud',
  },
  calendar: {
    id: 'calendar',
    label: 'Calendar',
    shortName: 'Calendar',
    themeColor: '#2E8BC0',
    bgColor: '#F4FAFF',
    description: 'Clean minimal day card',
  },
  dot: {
    id: 'dot',
    label: 'Home',
    shortName: 'Home',
    themeColor: '#6EB5E5',
    bgColor: '#F4FAFF',
    description: 'Quiet single sky circle',
  },
};

export const ICON_PRESET_IDS: IconPresetId[] = [
  'sky',
  'notes',
  'calculator',
  'weather',
  'calendar',
  'dot',
];

export type ThemeShadeId = 'clear' | 'mist' | 'breeze';

export interface ThemeShadeMeta {
  id: ThemeShadeId;
  label: string;
  swatch: string;
}

export const THEME_SHADES: ThemeShadeMeta[] = [
  { id: 'clear', label: 'Clear Sky', swatch: '#2F9CE4' },
  { id: 'mist', label: 'Morning Mist', swatch: '#5AAFE6' },
  { id: 'breeze', label: 'Deep Breeze', swatch: '#1F7FC4' },
];

export const LIMITS = {
  MAX_MEDIA_BYTES: 5 * 1024 * 1024,
  MAX_GROUP_MEMBERS: 10,
  INVITE_TTL_MS: 24 * 60 * 60 * 1000,
  PAIR_TOKEN_TTL_MS: 10 * 60 * 1000,
  QUEUE_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  MAX_VOICE_SECONDS: 120,
  MAX_IMAGE_DIM: 1280,
  AUTH_MAX_SKEW_MS: 120 * 1000,
  RATE_LIMIT_MAX_ATTEMPTS: 5,
  RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000,
  MAX_JSON_BYTES: 256 * 1024,
  MAX_ENVELOPE_BYTES: 128 * 1024,
} as const;

export interface DevicePublicInfo {
  deviceId: string;
  label: string;
  ecdhPubJwk: JsonWebKey;
  ecdsaPubJwk: JsonWebKey;
  createdAt: number;
  lastSeenAt: number;
}

export interface UserPublicInfo {
  userId: string;
  displayName: string;
  devices: DevicePublicInfo[];
}

export interface ContactRequestInfo {
  id: string;
  fromUserId: string;
  fromDisplayName: string;
  toUserId: string;
  toDisplayName: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: number;
}

export interface GroupPublicInfo {
  groupId: string;
  name: string;
  creatorUserId: string;
  createdAt: number;
  members: UserPublicInfo[];
}

export type EnvelopeKind = 'chat' | 'receipt' | 'control';

export interface EncryptedEnvelope {
  id: string;
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  recipientDeviceId: string;
  kind: EnvelopeKind;
  ciphertextB64: string;
  ivB64: string;
  createdAt: number;
}

export interface OutboundEnvelopeInput {
  id?: string;
  conversationId: string;
  recipientDeviceId: string;
  kind: EnvelopeKind;
  ciphertextB64: string;
  ivB64: string;
}

export type WsClientMsg =
  | { type: 'auth'; deviceId: string; ts: number; sig: string }
  | { type: 'ack'; envelopeId: string }
  | { type: 'send'; clientMsgId: string; envelopes: OutboundEnvelopeInput[] }
  | { type: 'typing'; conversationId: string; isTyping: boolean }
  | { type: 'ping' };

export type WsServerMsg =
  | { type: 'auth_ok'; userId: string; deviceId: string }
  | { type: 'auth_error'; message: string }
  | { type: 'envelope'; envelope: EncryptedEnvelope }
  | { type: 'sent'; clientMsgId: string; deliveredIds: string[]; rejectedDeviceIds: string[] }
  | { type: 'typing'; conversationId: string; fromUserId: string; fromDeviceId: string; isTyping: boolean }
  | { type: 'devices_updated'; userId: string; devices: DevicePublicInfo[] }
  | { type: 'contacts_updated' }
  | { type: 'groups_updated' }
  | { type: 'device_revoked'; deviceId: string }
  | { type: 'error'; message: string }
  | { type: 'pong' };
