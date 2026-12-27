import { useState } from 'preact/hooks';
import { ICON_PRESETS } from '@shared/types';
import {
  apiCreateGroup,
  apiCreateInvite,
  apiRedeemInvite,
  apiRespondRequest,
  apiRevokeInvite,
} from '../sync/api';
import { dmConversationId, type SkySyncClient } from '../sync/client';
import type { VaultSession } from '../vault/vault';
import { IconClose, IconLock, IconPlus, IconSettings } from './Icons';

export interface ConvSummary {
  id: string;
  title: string;
  isGroup: boolean;
  isPinned: boolean;
  lastText: string;
  lastAt: number;
}

interface Props {
  session: VaultSession;
  sync: SkySyncClient;
  activeConvId: string | null;
  onSelectConv: (id: string) => void;
  onOpenSettings: () => void;
  onLock: () => void;
  onChanged: () => void;
}

function formatTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function ChatsHome({
  session,
  sync,
  activeConvId,
  onSelectConv,
  onOpenSettings,
  onLock,
  onChanged,
}: Props) {
  const state = session.getState();
  const [showAdd, setShowAdd] = useState(false);
  const [addTab, setAddTab] = useState<'invite' | 'group'>('invite');
  const [inviteInput, setInviteInput] = useState('');
  const [groupName, setGroupName] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const msgs = session.getMessages();
  const latestByConv = new Map<string, { text: string; at: number }>();
  for (const m of msgs) {
    const prev = latestByConv.get(m.conversationId);
    if (!prev || m.createdAt >= prev.at) {
      const label = m.media
        ? m.media.kind === 'image'
          ? m.text || 'Photo'
          : 'Voice note'
        : m.text;
      latestByConv.set(m.conversationId, { text: label, at: m.createdAt });
    }
  }

  const summaries: ConvSummary[] = [];
  for (const c of state.contacts) {
    const cid = dmConversationId(state.userId, c.userId);
    const last = latestByConv.get(cid);
    summaries.push({
      id: cid,
      title: c.displayName,
      isGroup: false,
      isPinned: state.pinnedConversationIds.includes(cid),
      lastText: last?.text || 'No messages yet',
      lastAt: last?.at ?? 0,
    });
  }
  for (const g of state.groups) {
    const last = latestByConv.get(g.groupId);
    summaries.push({
      id: g.groupId,
      title: g.name,
      isGroup: true,
      isPinned: state.pinnedConversationIds.includes(g.groupId),
      lastText: last?.text || `${g.members.length} members`,
      lastAt: last?.at ?? g.createdAt,
    });
  }

  summaries.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return b.lastAt - a.lastAt;
  });

  const pinned = summaries.filter((s) => s.isPinned);
  const others = summaries.filter((s) => !s.isPinned);
  const presetMeta = ICON_PRESETS[state.settings.iconPreset];

  const handleGenerateInvite = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiCreateInvite(sync.getCreds());
      await sync.refreshDirectory();
      setFeedback({ kind: 'ok', text: `Invite code created: ${res.code} (24h, single-use)` });
      onChanged();
    } catch (e) {
      setFeedback({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async () => {
    if (!inviteInput.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRedeemInvite(sync.getCreds(), inviteInput.trim());
      setInviteInput('');
      await sync.refreshDirectory();
      setFeedback({ kind: 'ok', text: `Request sent to ${res.toDisplayName}` });
      onChanged();
    } catch (e) {
      setFeedback({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleRespond = async (requestId: string, accept: boolean) => {
    try {
      await apiRespondRequest(sync.getCreds(), requestId, accept);
      await sync.refreshDirectory();
      onChanged();
    } catch (e) {
      setFeedback({ kind: 'err', text: (e as Error).message });
    }
  };

  const handleCreateGroup = async () => {
    if (!groupName.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const g = await apiCreateGroup(sync.getCreds(), groupName.trim(), selectedMembers);
      setGroupName('');
      setSelectedMembers([]);
      setShowAdd(false);
      await sync.refreshDirectory();
      onSelectConv(g.groupId);
      onChanged();
    } catch (e) {
      setFeedback({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const renderRow = (c: ConvSummary) => (
    <button
      key={c.id}
      class={`chat-row ${activeConvId === c.id ? 'active' : ''}`}
      onClick={() => onSelectConv(c.id)}
    >
      <div class="avatar">{c.title.slice(0, 1).toUpperCase()}</div>
      <div class="grow">
        <div class="chat-row-top">
          <span class="chat-row-name">{c.title}</span>
          {c.isPinned && <span class="pin-badge">Pinned</span>}
          <span class="chat-row-time">{formatTime(c.lastAt)}</span>
        </div>
        <div class="chat-row-preview">{c.lastText}</div>
      </div>
    </button>
  );

  return (
    <div class="pane-left">
      <div class="topbar">
        <img
          src={`/icons/${state.settings.iconPreset}.svg`}
          alt=""
          width="30"
          height="30"
          style={{ borderRadius: '9px' }}
        />
        <div class="grow">
          <div class="topbar-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>{presetMeta.label}</span>
            <span class={`status-dot ${sync.connected ? 'online' : ''}`} title={sync.connected ? 'Connected' : 'Reconnecting'} />
          </div>
          <div class="topbar-sub">{state.displayName} · {state.deviceLabel}</div>
        </div>
        <button class="icon-btn" onClick={() => { setFeedback(null); setShowAdd(true); }} title="Add chat or group" aria-label="Add chat">
          <IconPlus />
        </button>
        <button class="icon-btn" onClick={onLock} title="Lock app" aria-label="Lock app">
          <IconLock />
        </button>
        <button class="icon-btn" onClick={onOpenSettings} title="Settings" aria-label="Settings">
          <IconSettings />
        </button>
      </div>

      <div class="scroll">
        {state.pendingIncoming.length > 0 && (
          <div>
            <div class="chat-section-label">Requests</div>
            {state.pendingIncoming.map((r) => (
              <div key={r.id} class="chat-row" style={{ cursor: 'default' }}>
                <div class="avatar sm">{r.fromDisplayName.slice(0, 1).toUpperCase()}</div>
                <div class="grow">
                  <div class="chat-row-name">{r.fromDisplayName}</div>
                  <div class="muted" style={{ fontSize: '12px' }}>Wants to connect</div>
                </div>
                <button class="btn btn-primary" style={{ padding: '6px 10px', fontSize: '12px' }} onClick={() => handleRespond(r.id, true)}>
                  Accept
                </button>
                <button class="btn btn-soft" style={{ padding: '6px 10px', fontSize: '12px' }} onClick={() => handleRespond(r.id, false)}>
                  No
                </button>
              </div>
            ))}
          </div>
        )}

        {pinned.length > 0 && (
          <div>
            <div class="chat-section-label">Pinned</div>
            {pinned.map(renderRow)}
          </div>
        )}

        {others.length > 0 && (
          <div>
            {pinned.length > 0 && <div class="chat-section-label">Chats</div>}
            {others.map(renderRow)}
          </div>
        )}

        {summaries.length === 0 && state.pendingIncoming.length === 0 && (
          <div style={{ padding: '44px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'center' }}>
            <div class="muted">No chats yet. Share a private invite code with your partner or a friend.</div>
            <button class="btn btn-primary" onClick={() => setShowAdd(true)}>
              Invite or Connect
            </button>
          </div>
        )}
      </div>

      {showAdd && (
        <div class="modal-backdrop" onClick={() => setShowAdd(false)}>
          <div class="modal-card" onClick={(e) => e.stopPropagation()}>
            <div class="row-between">
              <strong style={{ fontSize: '16px' }}>Connect</strong>
              <button class="icon-btn" onClick={() => setShowAdd(false)} aria-label="Close">
                <IconClose />
              </button>
            </div>

            <div class="tabs" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <button class={`tab ${addTab === 'invite' ? 'active' : ''}`} onClick={() => setAddTab('invite')}>
                Invite Code
              </button>
              <button class={`tab ${addTab === 'group' ? 'active' : ''}`} onClick={() => setAddTab('group')}>
                New Group
              </button>
            </div>

            {feedback && (
              <div class={feedback.kind === 'ok' ? 'ok-text' : 'error-text'}>{feedback.text}</div>
            )}

            {addTab === 'invite' ? (
              <>
                <div class="field">
                  <label>Enter a friend's invite code</label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="text"
                      placeholder="SKY-XXXXXXXX"
                      value={inviteInput}
                      onInput={(e) => setInviteInput((e.target as HTMLInputElement).value)}
                    />
                    <button class="btn btn-primary" disabled={busy || !inviteInput.trim()} onClick={handleRedeem}>
                      Add
                    </button>
                  </div>
                </div>

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div class="row-between">
                    <span style={{ fontWeight: 600, fontSize: '13px' }}>Your active invite codes</span>
                    <button class="btn btn-soft" style={{ padding: '6px 10px', fontSize: '12px' }} disabled={busy} onClick={handleGenerateInvite}>
                      + Generate
                    </button>
                  </div>
                  {state.activeInvites.length === 0 ? (
                    <div class="muted" style={{ fontSize: '12px' }}>Single-use codes expire after 24 hours.</div>
                  ) : (
                    state.activeInvites.map((inv) => (
                      <div key={inv.code} class="row-between" style={{ background: 'var(--bg)', padding: '7px 10px', borderRadius: '10px' }}>
                        <code style={{ fontWeight: 700, fontSize: '13px' }}>{inv.code}</code>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          <button
                            class="btn btn-soft"
                            style={{ padding: '4px 8px', fontSize: '11.5px' }}
                            onClick={() => {
                              void navigator.clipboard?.writeText(inv.code);
                              setFeedback({ kind: 'ok', text: `Copied ${inv.code}` });
                            }}
                          >
                            Copy
                          </button>
                          <button
                            class="btn btn-danger"
                            style={{ padding: '4px 8px', fontSize: '11.5px' }}
                            onClick={async () => {
                              await apiRevokeInvite(sync.getCreds(), inv.code);
                              await sync.refreshDirectory();
                              onChanged();
                            }}
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <>
                <div class="field">
                  <label>Group name (up to 10 people)</label>
                  <input
                    type="text"
                    maxLength={48}
                    placeholder="e.g. Close Friends"
                    value={groupName}
                    onInput={(e) => setGroupName((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="field">
                  <label>Select members</label>
                  {state.contacts.length === 0 ? (
                    <div class="muted" style={{ fontSize: '12px' }}>Add contacts first using invite codes.</div>
                  ) : (
                    state.contacts.map((c) => {
                      const checked = selectedMembers.includes(c.userId);
                      return (
                        <label
                          key={c.userId}
                          class="row-between"
                          style={{
                            padding: '8px 10px',
                            borderRadius: '10px',
                            background: checked ? 'var(--surface-tint)' : 'var(--bg)',
                            cursor: 'pointer',
                          }}
                        >
                          <span>{c.displayName}</span>
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={checked}
                            onChange={() =>
                              setSelectedMembers((prev) =>
                                prev.includes(c.userId)
                                  ? prev.filter((id) => id !== c.userId)
                                  : [...prev, c.userId]
                              )
                            }
                          />
                        </label>
                      );
                    })
                  )}
                </div>
                <button class="btn btn-primary" disabled={busy || !groupName.trim()} onClick={handleCreateGroup}>
                  Create Group
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
