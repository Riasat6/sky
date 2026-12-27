import { useEffect, useRef, useState } from 'preact/hooks';
import { computeSafetyNumber } from '../crypto/e2ee';
import { compressImageFile, startVoiceRecording, type VoiceRecorder } from '../media/compress';
import {
  apiAddGroupMember,
  apiBlockUser,
  apiRemoveGroupMember,
} from '../sync/api';
import { dmConversationId, type SkySyncClient } from '../sync/client';
import type { ChatMessage, MediaAttachmentMeta, VaultSession } from '../vault/vault';
import {
  IconBack,
  IconClose,
  IconImage,
  IconInfo,
  IconMic,
  IconSend,
  IconShield,
} from './Icons';

interface Props {
  session: VaultSession;
  sync: SkySyncClient;
  conversationId: string;
  onBack: () => void;
  onChanged: () => void;
}

const QUICK_EMOJIS = ['❤️', '👍', '😂', '😮', '😢', '✨'];

function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChatScreen({ session, sync, conversationId, onBack, onChanged }: Props) {
  const state = session.getState();
  const isGroup = conversationId.startsWith('g_');
  const group = isGroup ? state.groups.find((g) => g.groupId === conversationId) ?? null : null;
  const peerUser = !isGroup
    ? state.contacts.find((c) => dmConversationId(state.userId, c.userId) === conversationId) ?? null
    : null;
  const title = group?.name ?? peerUser?.displayName ?? 'Chat';
  const isPinned = state.pinnedConversationIds.includes(conversationId);

  const messages = session.getMessages(conversationId);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [activeMsgId, setActiveMsgId] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [safetyNum, setSafetyNum] = useState<string>('');
  const [busyMedia, setBusyMedia] = useState(false);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const [loadingMediaId, setLoadingMediaId] = useState<string | null>(null);
  const [recorder, setRecorder] = useState<VoiceRecorder | null>(null);
  const [recSecs, setRecSecs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const typingTimerRef = useRef<number | null>(null);

  const typingSet = sync.typingByConv.get(conversationId);
  const someoneTyping = Boolean(typingSet && typingSet.size > 0);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversationId, messages.length]);

  useEffect(() => {
    const unreadIds = messages
      .filter((m) => m.senderUserId !== state.userId && m.status !== 'read')
      .map((m) => m.id);
    if (unreadIds.length > 0 && sync.connected) {
      void sync.sendReceipt(conversationId, 'read', unreadIds);
      for (const id of unreadIds) {
        void session.updateMessage(id, { status: 'read' });
      }
    }
  }, [conversationId, messages.length, sync.connected]);

  useEffect(() => {
    if (!showInfo || isGroup || !peerUser) return;
    void computeSafetyNumber(
      state.ownDevices.map((d) => d.ecdhPubJwk),
      peerUser.devices.map((d) => d.ecdhPubJwk)
    ).then(setSafetyNum);
  }, [showInfo, isGroup, peerUser?.userId]);

  useEffect(() => {
    if (!recorder) {
      setRecSecs(0);
      return;
    }
    const id = window.setInterval(() => setRecSecs((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recorder]);

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setText('');
    const reply = replyTo;
    setReplyTo(null);
    sync.sendTyping(conversationId, false);
    try {
      await sync.sendTextMessage(
        conversationId,
        trimmed,
        reply
          ? {
              replyToId: reply.id,
              replyPreview: reply.text || (reply.media?.kind === 'image' ? 'Photo' : 'Voice note'),
            }
          : undefined
      );
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleTextInput = (val: string) => {
    setText(val);
    sync.sendTyping(conversationId, val.length > 0);
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => {
      sync.sendTyping(conversationId, false);
    }, 2500);
  };

  const handlePickImage = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setBusyMedia(true);
    try {
      const comp = await compressImageFile(file);
      await sync.sendMediaMessage(conversationId, {
        kind: 'image',
        bytes: comp.bytes,
        mime: comp.mime,
        width: comp.width,
        height: comp.height,
      });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyMedia(false);
    }
  };

  const handleToggleRecord = async () => {
    setError(null);
    if (recorder) {
      const rec = recorder;
      setRecorder(null);
      setBusyMedia(true);
      try {
        const res = await rec.stop();
        await sync.sendMediaMessage(conversationId, {
          kind: 'voice',
          bytes: res.bytes,
          mime: res.mime,
          durationSec: res.durationSec,
        });
        onChanged();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusyMedia(false);
      }
      return;
    }
    try {
      const rec = await startVoiceRecording({
        onAutoStop: async (res) => {
          setRecorder(null);
          setBusyMedia(true);
          try {
            await sync.sendMediaMessage(conversationId, {
              kind: 'voice',
              bytes: res.bytes,
              mime: res.mime,
              durationSec: res.durationSec,
            });
            onChanged();
          } finally {
            setBusyMedia(false);
          }
        },
      });
      setRecorder(rec);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleLoadMedia = async (media: MediaAttachmentMeta) => {
    setError(null);
    setLoadingMediaId(media.mediaId);
    try {
      const blob = await sync.downloadAndDecryptMedia(media);
      const url = URL.createObjectURL(blob);
      setMediaUrls((prev) => ({ ...prev, [media.mediaId]: url }));
    } catch (e) {
      setError((e as Error).message || 'Could not load encrypted media');
    } finally {
      setLoadingMediaId(null);
    }
  };

  const togglePin = async () => {
    const set = new Set(state.pinnedConversationIds);
    if (set.has(conversationId)) set.delete(conversationId);
    else set.add(conversationId);
    state.pinnedConversationIds = Array.from(set);
    await session.saveState();
    onChanged();
  };

  const getSenderName = (uid: string): string => {
    if (uid === state.userId) return 'You';
    return (
      state.contacts.find((c) => c.userId === uid)?.displayName ??
      group?.members.find((m) => m.userId === uid)?.displayName ??
      'Member'
    );
  };

  const tickLabel = (status: ChatMessage['status']) => {
    if (status === 'sending') return '…';
    if (status === 'sent') return '✓';
    if (status === 'delivered') return '✓✓';
    if (status === 'read') return '✓✓';
    return '!';
  };

  return (
    <div class="pane-right">
      <div class="topbar">
        <button class="icon-btn mobile-only" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <div class="avatar sm">{title.slice(0, 1).toUpperCase()}</div>
        <div class="grow">
          <div class="topbar-title">{title}</div>
          <div class="topbar-sub">
            {someoneTyping
              ? 'Typing…'
              : isGroup
                ? `${group?.members.length ?? 0} members · Encrypted`
                : 'End-to-end encrypted'}
          </div>
        </div>
        <button class="icon-btn" onClick={() => setShowInfo(true)} title="Chat info" aria-label="Chat info">
          <IconInfo />
        </button>
      </div>

      {error && (
        <div class="error-text" style={{ margin: '8px 12px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss"><IconClose /></button>
        </div>
      )}

      <div class="msg-list" ref={listRef}>
        {messages.length === 0 && (
          <div class="muted" style={{ textAlign: 'center', margin: 'auto', padding: '24px' }}>
            Messages here are encrypted on your device before leaving it.
          </div>
        )}

        {messages.map((m) => {
          const mine = m.senderUserId === state.userId;
          const loadedUrl = m.media ? mediaUrls[m.media.mediaId] : undefined;
          const showBar = activeMsgId === m.id;
          return (
            <div key={m.id} class={`msg-wrap ${mine ? 'out' : 'in'}`}>
              {isGroup && !mine && <div class="msg-sender">{getSenderName(m.senderUserId)}</div>}
              <div
                class="bubble"
                onClick={() => setActiveMsgId((cur) => (cur === m.id ? null : m.id))}
              >
                {m.replyPreview && <div class="reply-quote">{m.replyPreview}</div>}

                {m.media && !loadedUrl && (
                  <button
                    class="media-placeholder"
                    disabled={loadingMediaId === m.media.mediaId}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleLoadMedia(m.media!);
                    }}
                  >
                    {m.media.kind === 'image' ? <IconImage /> : <IconMic />}
                    <span>
                      {loadingMediaId === m.media.mediaId
                        ? 'Decrypting…'
                        : m.media.kind === 'image'
                          ? `Tap to view photo (${fmtBytes(m.media.size)})`
                          : `Tap to play voice (${m.media.durationSec ?? 0}s)`}
                    </span>
                  </button>
                )}

                {m.media?.kind === 'image' && loadedUrl && (
                  <img class="msg-image" src={loadedUrl} alt="Encrypted photo" loading="lazy" />
                )}

                {m.media?.kind === 'voice' && loadedUrl && (
                  <audio class="msg-audio" controls src={loadedUrl} preload="metadata" />
                )}

                {m.text && <div>{m.text}</div>}
              </div>

              {Object.keys(m.reactions).length > 0 && (
                <div class="reactions-row">
                  {Object.entries(m.reactions).map(([emoji, users]) => (
                    <button
                      key={emoji}
                      class={`reaction-pill ${users.includes(state.userId) ? 'mine' : ''}`}
                      onClick={() => void sync.toggleReaction(conversationId, m.id, emoji)}
                    >
                      {emoji} {users.length > 1 ? users.length : ''}
                    </button>
                  ))}
                </div>
              )}

              {showBar && (
                <div class="msg-actions">
                  {QUICK_EMOJIS.map((em) => (
                    <button
                      key={em}
                      onClick={() => {
                        setActiveMsgId(null);
                        void sync.toggleReaction(conversationId, m.id, em);
                      }}
                    >
                      {em}
                    </button>
                  ))}
                  <button
                    style={{ fontSize: '12px', fontWeight: 600, color: 'var(--primary-dark)' }}
                    onClick={() => {
                      setReplyTo(m);
                      setActiveMsgId(null);
                    }}
                  >
                    Reply
                  </button>
                </div>
              )}

              <div class="msg-meta">
                <span>{fmtClock(m.createdAt)}</span>
                {mine && (
                  <span style={{ color: m.status === 'read' ? 'var(--primary-dark)' : undefined }}>
                    {tickLabel(m.status)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div class="composer-wrap">
        {replyTo && (
          <div class="reply-bar">
            <div class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <strong>{getSenderName(replyTo.senderUserId)}:</strong>{' '}
              {replyTo.text || (replyTo.media?.kind === 'image' ? 'Photo' : 'Voice note')}
            </div>
            <button onClick={() => setReplyTo(null)} aria-label="Cancel reply">
              <IconClose />
            </button>
          </div>
        )}

        <div class="composer-row">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const input = e.target as HTMLInputElement;
              void handlePickImage(input.files?.[0]);
              input.value = '';
            }}
          />

          {recorder ? (
            <>
              <button
                class="icon-btn"
                onClick={() => {
                  recorder.cancel();
                  setRecorder(null);
                }}
                aria-label="Cancel recording"
              >
                <IconClose />
              </button>
              <div class="recording-bar">● Recording {recSecs}s / 120s</div>
              <button class="btn btn-primary" style={{ borderRadius: '20px' }} onClick={handleToggleRecord}>
                Send
              </button>
            </>
          ) : (
            <>
              <button
                class="icon-btn"
                disabled={busyMedia}
                onClick={() => fileRef.current?.click()}
                title="Send compressed photo"
                aria-label="Send photo"
              >
                <IconImage />
              </button>
              <textarea
                class="composer-input"
                rows={1}
                placeholder={busyMedia ? 'Encrypting media…' : 'Message'}
                value={text}
                onInput={(e) => handleTextInput((e.target as HTMLTextAreaElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
              />
              {text.trim() ? (
                <button class="btn btn-primary" style={{ width: '40px', height: '40px', padding: 0, borderRadius: '50%' }} onClick={handleSend} aria-label="Send">
                  <IconSend />
                </button>
              ) : (
                <button
                  class="icon-btn"
                  disabled={busyMedia}
                  onClick={handleToggleRecord}
                  title="Record voice note"
                  aria-label="Record voice note"
                >
                  <IconMic />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {showInfo && (
        <div class="modal-backdrop" onClick={() => setShowInfo(false)}>
          <div class="modal-card" onClick={(e) => e.stopPropagation()}>
            <div class="row-between">
              <strong style={{ fontSize: '16px' }}>{title}</strong>
              <button class="icon-btn" onClick={() => setShowInfo(false)} aria-label="Close">
                <IconClose />
              </button>
            </div>

            <button class="btn btn-soft" onClick={togglePin}>
              {isPinned ? 'Unpin chat' : 'Pin chat to top'}
            </button>

            {!isGroup && peerUser && (
              <>
                <div class="settings-group">
                  <div class="settings-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <IconShield /> Safety Number
                  </div>
                  <div class="safety-num">{safetyNum || '…'}</div>
                  <div class="muted" style={{ fontSize: '12px' }}>
                    Compare this number with {peerUser.displayName} to confirm your chat is directly encrypted.
                  </div>
                </div>
                <div class="muted" style={{ fontSize: '12px' }}>
                  Linked devices: {peerUser.devices.length}
                </div>
                <button
                  class="btn btn-danger"
                  onClick={async () => {
                    await apiBlockUser(sync.getCreds(), peerUser.userId);
                    await sync.refreshDirectory();
                    setShowInfo(false);
                    onBack();
                    onChanged();
                  }}
                >
                  Block & remove contact
                </button>
              </>
            )}

            {isGroup && group && (
              <div class="settings-group">
                <div class="settings-title">Members ({group.members.length}/10)</div>
                {group.members.map((m) => (
                  <div key={m.userId} class="row-between">
                    <span style={{ fontSize: '13.5px' }}>
                      {m.displayName} {m.userId === group.creatorUserId ? '· Admin' : ''}
                    </span>
                    {group.creatorUserId === state.userId && m.userId !== state.userId && (
                      <button
                        class="btn btn-danger"
                        style={{ padding: '4px 8px', fontSize: '11.5px' }}
                        onClick={async () => {
                          await apiRemoveGroupMember(sync.getCreds(), group.groupId, m.userId);
                          await sync.refreshDirectory();
                          onChanged();
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
                {group.creatorUserId === state.userId && group.members.length < 10 && (
                  <div style={{ borderTop: '1px solid var(--border)', paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <span class="muted" style={{ fontSize: '12px' }}>Add a contact</span>
                    {state.contacts
                      .filter((c) => !group.members.some((m) => m.userId === c.userId))
                      .map((c) => (
                        <div key={c.userId} class="row-between">
                          <span style={{ fontSize: '13px' }}>{c.displayName}</span>
                          <button
                            class="btn btn-soft"
                            style={{ padding: '4px 8px', fontSize: '11.5px' }}
                            onClick={async () => {
                              await apiAddGroupMember(sync.getCreds(), group.groupId, c.userId);
                              await sync.refreshDirectory();
                              onChanged();
                            }}
                          >
                            + Add
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
