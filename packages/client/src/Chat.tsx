import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_CHAT_LENGTH, type ClientMessage, type RoomView } from '@hexsettle/engine';
import { PLAYER_COLORS } from './theme';

/** Messages between the players at this table. People watching can read but not write. */
export function Chat({ room, send }: { room: RoomView; send: (message: ClientMessage) => void }) {
  const [text, setText] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const lastId = room.chat.at(-1)?.id;
  // Scroll the list itself, never the page.
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lastId]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message) return;
    send({ t: 'chat', text: message });
    setText('');
  };

  return (
    <div className="chat">
      <ol className="chat-list" ref={list}>
        {room.chat.length === 0 && <li className="muted small">No messages yet.</li>}
        {room.chat.map((entry) => (
          <li key={entry.id}>
            <b style={{ borderBottomColor: entry.seat === null ? undefined : PLAYER_COLORS[entry.seat]?.fill }}>
              {entry.seat !== null && entry.seat === room.you ? 'You' : entry.name}
            </b> {entry.text}
          </li>
        ))}
      </ol>
      {room.you !== null ? (
        <form className="chat-form" onSubmit={submit}>
          <input
            value={text}
            maxLength={MAX_CHAT_LENGTH}
            onChange={(e) => setText(e.target.value)}
            placeholder="Message the table"
            aria-label="Chat message"
            enterKeyHint="send"
            autoComplete="off"
          />
          <button className="btn btn-primary btn-small" disabled={!text.trim()}>
            Send
          </button>
        </form>
      ) : (
        <p className="muted small">Only players can write here.</p>
      )}
      <p className="chat-note muted">
        Chat is not moderated or monitored. <a href="/policy.html" target="_blank" rel="noreferrer">Privacy and terms</a>
      </p>
    </div>
  );
}

/**
 * How many messages from other people have arrived since the chat was last on screen,
 * with a sound for each new one.
 */
export function useUnreadChat(room: RoomView, visible: boolean, onNew: () => void): number {
  const lastId = room.chat.at(-1)?.id ?? 0;
  const [seen, setSeen] = useState(lastId);
  const heard = useRef(lastId);
  useEffect(() => {
    if (visible) setSeen(lastId);
  }, [visible, lastId]);
  useEffect(() => {
    if (lastId <= heard.current) return;
    heard.current = lastId;
    if (room.you === null || room.chat.at(-1)?.seat !== room.you) onNew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId]);
  return visible ? 0 : room.chat.filter((entry) => entry.id > seen && (room.you === null || entry.seat !== room.you)).length;
}
