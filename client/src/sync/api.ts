import type {
  ContactRequestInfo,
  DevicePublicInfo,
  GroupPublicInfo,
  UserPublicInfo,
} from '@shared/types';
import { sha256Hex, signAuthPayload } from '../crypto/e2ee';

export interface AuthCreds {
  deviceId: string;
  ecdsaPrivateJwk: JsonWebKey;
}

export interface HealthResponse {
  ok: boolean;
  pushPublicKey: string | null;
}

export interface RegisterResponse {
  userId: string;
  deviceId: string;
  displayName: string;
  devices: DevicePublicInfo[];
}

export interface ContactsResponse {
  contacts: UserPublicInfo[];
  pendingIncoming: ContactRequestInfo[];
  pendingOutgoing: ContactRequestInfo[];
  blockedIds: string[];
  activeInvites: Array<{ code: string; expiresAt: number }>;
}

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data.error ?? `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

export async function signedFetch(
  creds: AuthCreds,
  method: string,
  pathname: string,
  body?: Uint8Array | string,
  extraHeaders: Record<string, string> = {}
): Promise<Response> {
  const ts = Date.now();
  const raw =
    body === undefined
      ? new Uint8Array(0)
      : typeof body === 'string'
        ? new TextEncoder().encode(body)
        : body;
  const bodyHash = raw.length > 0 ? await sha256Hex(raw) : '';
  const sig = await signAuthPayload(creds.ecdsaPrivateJwk, `${method}:${pathname}:${ts}:${bodyHash}`);
  const fetchBody =
    method === 'GET' || method === 'DELETE'
      ? undefined
      : typeof body === 'string'
        ? body
        : raw
          ? (raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer)
          : undefined;
  return fetch(pathname, {
    method,
    headers: {
      'x-sky-device': creds.deviceId,
      'x-sky-ts': String(ts),
      'x-sky-sig': sig,
      ...extraHeaders,
    },
    body: fetchBody,
  });
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as HealthResponse;
}

export async function apiRegister(input: {
  accessCode: string;
  displayName: string;
  device: { label: string; ecdhPubJwk: JsonWebKey; ecdsaPubJwk: JsonWebKey };
}): Promise<RegisterResponse> {
  const res = await fetch('/api/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as RegisterResponse;
}

export async function apiPairDevice(input: {
  token: string;
  device: { label: string; ecdhPubJwk: JsonWebKey; ecdsaPubJwk: JsonWebKey };
}): Promise<RegisterResponse> {
  const res = await fetch('/api/devices/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as RegisterResponse;
}

export async function apiGetMe(creds: AuthCreds): Promise<UserPublicInfo & { currentDeviceId: string }> {
  const res = await signedFetch(creds, 'GET', '/api/me');
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as UserPublicInfo & { currentDeviceId: string };
}

export async function apiCreatePairToken(creds: AuthCreds): Promise<{ token: string; expiresAt: number }> {
  const res = await signedFetch(creds, 'POST', '/api/devices/pair-token');
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as { token: string; expiresAt: number };
}

export async function apiRevokeDevice(creds: AuthCreds, deviceId: string): Promise<{ devices: DevicePublicInfo[] }> {
  const res = await signedFetch(creds, 'DELETE', `/api/devices/${encodeURIComponent(deviceId)}`);
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as { devices: DevicePublicInfo[] };
}

export async function apiGetContacts(creds: AuthCreds): Promise<ContactsResponse> {
  const res = await signedFetch(creds, 'GET', '/api/contacts');
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as ContactsResponse;
}

export async function apiCreateInvite(creds: AuthCreds): Promise<{ code: string; expiresAt: number }> {
  const res = await signedFetch(creds, 'POST', '/api/invites');
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as { code: string; expiresAt: number };
}

export async function apiRevokeInvite(creds: AuthCreds, code: string): Promise<void> {
  const res = await signedFetch(creds, 'DELETE', `/api/invites/${encodeURIComponent(code)}`);
  if (!res.ok) throw new Error(await parseError(res));
}

export async function apiRedeemInvite(creds: AuthCreds, code: string): Promise<{ requestId: string; toDisplayName: string }> {
  const res = await signedFetch(
    creds,
    'POST',
    '/api/invites/redeem',
    JSON.stringify({ code }),
    { 'content-type': 'application/json' }
  );
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as { requestId: string; toDisplayName: string };
}

export async function apiRespondRequest(creds: AuthCreds, requestId: string, accept: boolean): Promise<void> {
  const res = await signedFetch(
    creds,
    'POST',
    `/api/requests/${encodeURIComponent(requestId)}/respond`,
    JSON.stringify({ accept }),
    { 'content-type': 'application/json' }
  );
  if (!res.ok) throw new Error(await parseError(res));
}

export async function apiBlockUser(creds: AuthCreds, userId: string): Promise<void> {
  const res = await signedFetch(creds, 'POST', `/api/blocks/${encodeURIComponent(userId)}`);
  if (!res.ok) throw new Error(await parseError(res));
}

export async function apiUnblockUser(creds: AuthCreds, userId: string): Promise<void> {
  const res = await signedFetch(creds, 'DELETE', `/api/blocks/${encodeURIComponent(userId)}`);
  if (!res.ok) throw new Error(await parseError(res));
}

export async function apiGetGroups(creds: AuthCreds): Promise<{ groups: GroupPublicInfo[] }> {
  const res = await signedFetch(creds, 'GET', '/api/groups');
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as { groups: GroupPublicInfo[] };
}

export async function apiCreateGroup(
  creds: AuthCreds,
  name: string,
  memberIds: string[]
): Promise<GroupPublicInfo> {
  const res = await signedFetch(
    creds,
    'POST',
    '/api/groups',
    JSON.stringify({ name, memberIds }),
    { 'content-type': 'application/json' }
  );
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as GroupPublicInfo;
}

export async function apiAddGroupMember(creds: AuthCreds, groupId: string, userId: string): Promise<GroupPublicInfo> {
  const res = await signedFetch(
    creds,
    'POST',
    `/api/groups/${encodeURIComponent(groupId)}/members`,
    JSON.stringify({ userId }),
    { 'content-type': 'application/json' }
  );
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as GroupPublicInfo;
}

export async function apiRemoveGroupMember(creds: AuthCreds, groupId: string, userId: string): Promise<GroupPublicInfo> {
  const res = await signedFetch(
    creds,
    'DELETE',
    `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`
  );
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as GroupPublicInfo;
}

export async function apiUploadMedia(
  creds: AuthCreds,
  conversationId: string,
  recipientDeviceIds: string[],
  encryptedBytes: Uint8Array
): Promise<{ mediaId: string; size: number }> {
  const res = await signedFetch(creds, 'POST', '/api/media', encryptedBytes, {
    'content-type': 'application/octet-stream',
    'x-sky-conversation': conversationId,
    'x-sky-recipients': JSON.stringify(recipientDeviceIds),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as { mediaId: string; size: number };
}

export async function apiDownloadMedia(creds: AuthCreds, mediaId: string): Promise<Uint8Array> {
  const res = await signedFetch(creds, 'GET', `/api/media/${encodeURIComponent(mediaId)}`);
  if (!res.ok) throw new Error(await parseError(res));
  return new Uint8Array(await res.arrayBuffer());
}

export async function apiAckMedia(creds: AuthCreds, mediaId: string): Promise<void> {
  await signedFetch(creds, 'DELETE', `/api/media/${encodeURIComponent(mediaId)}/ack`);
}

export async function apiSubscribePush(
  creds: AuthCreds,
  subscription: PushSubscriptionJSON,
  previewEnabled: boolean
): Promise<void> {
  const res = await signedFetch(
    creds,
    'POST',
    '/api/push/subscribe',
    JSON.stringify({ subscription, previewEnabled }),
    { 'content-type': 'application/json' }
  );
  if (!res.ok) throw new Error(await parseError(res));
}

export async function apiUnsubscribePush(creds: AuthCreds): Promise<void> {
  await signedFetch(creds, 'DELETE', '/api/push/subscribe');
}
