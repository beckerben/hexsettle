import { useState } from 'react';
import {
  RESOURCES,
  bagTotal,
  emptyBag,
  isOpenOffer,
  tradeAddressees,
  type Action,
  type Resource,
  type ResourceBag,
  type RoomView,
} from '@hexsettle/engine';
import { ResourceIcon } from './icons';
import { PLAYER_COLORS, RESOURCE_COLORS, RESOURCE_LABELS } from './theme';
import { BagView, Modal } from './ui';

function Picker({
  label,
  bag,
  hand,
  limit,
  onChange,
  any,
  onAny,
}: {
  label: string;
  bag: ResourceBag;
  /** Your hand, shown under each resource so you need not remember it. */
  hand?: ResourceBag;
  /** Most of each resource that may be picked. */
  limit(resource: Resource): number;
  onChange(resource: Resource, by: number): void;
  /** "Anything" for this side: on, off, or not on offer (undefined). */
  any?: boolean;
  onAny?(on: boolean): void;
}) {
  return (
    <div>
      <div className="picker-head">
        <p className="muted small">{label}</p>
        {any !== undefined && (
          <button className={any ? 'who on' : 'who'} aria-pressed={any} onClick={() => onAny?.(!any)}>
            <b>?</b> Anything
          </button>
        )}
      </div>
      {any ? (
        <p className="picker-any">
          <b>?</b> Anything. The other players say what they would trade.
        </p>
      ) : (
      <div className="picker">
        {RESOURCES.map((r) => (
          <div
            key={r}
            className={bag[r] > 0 ? 'picker-cell picked' : limit(r) === 0 ? 'picker-cell none' : 'picker-cell'}
            style={{ background: RESOURCE_COLORS[r] }}
          >
            <ResourceIcon resource={r} size={24} />
            <b>{bag[r]}</b>
            {hand && <span className="picker-have">have {hand[r]}</span>}
            <div className="picker-buttons">
              {/* A button that cannot be used is hidden, not greyed out; it keeps its space so nothing jumps. */}
              <button
                className={bag[r] === 0 ? 'btn btn-round btn-mini gone' : 'btn btn-round btn-mini'}
                disabled={bag[r] === 0}
                onClick={() => onChange(r, -1)}
                aria-label={`Less ${RESOURCE_LABELS[r]}`}
              >
                −
              </button>
              <button
                className={bag[r] >= limit(r) ? 'btn btn-round btn-mini gone' : 'btn btn-round btn-mini'}
                disabled={bag[r] >= limit(r)}
                onClick={() => onChange(r, 1)}
                aria-label={`More ${RESOURCE_LABELS[r]}`}
              >
                +
              </button>
            </div>
          </div>
        ))}
      </div>
      )}
    </div>
  );
}

/** Both halves of a trade, as two rows of counters. Used for a new offer and for a counter-offer. */
function useTerms(start?: { give: ResourceBag; want: ResourceBag; unfinished?: boolean }, allowAny = false) {
  const [give, setGive] = useState<ResourceBag>(() => (start ? { ...start.give } : emptyBag()));
  const [want, setWant] = useState<ResourceBag>(() => (start ? { ...start.want } : emptyBag()));
  // One side at most may be "anything"; it is sent as an empty side.
  const [any, setAny] = useState<'give' | 'want' | null>(() =>
    allowAny && start && !start.unfinished ? (bagTotal(start.give) === 0 ? 'give' : bagTotal(start.want) === 0 ? 'want' : null) : null,
  );
  const pickAny = (side: 'give' | 'want') => (on: boolean) => {
    setAny(on ? side : null);
    if (on) (side === 'give' ? setGive : setWant)(emptyBag());
  };
  return {
    give,
    want,
    ready: (any === 'give' || bagTotal(give) > 0) && (any === 'want' || bagTotal(want) > 0),
    pickers: (hand: ResourceBag) => (
      <>
        <Picker
          label="You give"
          bag={give}
          hand={hand}
          limit={(r) => (want[r] > 0 ? 0 : hand[r])}
          onChange={(r, by) => setGive((g) => ({ ...g, [r]: g[r] + by }))}
          any={allowAny && any !== 'want' ? any === 'give' : undefined}
          onAny={pickAny('give')}
        />
        <Picker
          label="You want"
          bag={want}
          hand={hand}
          limit={(r) => (give[r] > 0 ? 0 : 9)}
          onChange={(r, by) => setWant((w) => ({ ...w, [r]: w[r] + by }))}
          any={allowAny && any !== 'give' ? any === 'want' : undefined}
          onAny={pickAny('want')}
        />
      </>
    ),
  };
}

/** Compose an offer to everyone, or to the players you pick. With `start`, it changes the open offer instead. */
export function OfferDialog({
  room,
  hand,
  you,
  act,
  onClose,
  start,
  giving,
}: {
  room: RoomView;
  hand: ResourceBag;
  you: number;
  act(action: Action): void;
  onClose(): void;
  /** A quick trade: the dialog opens with one of this resource already on the giving side. */
  giving?: Resource;
  /** The open offer being changed: the dialog starts from it, and sending replaces it. */
  start?: { give: ResourceBag; want: ResourceBag; to: number[] };
}) {
  // Cards spent since the offer was made cannot be offered again.
  const terms = useTerms(
    start
      ? { give: Object.fromEntries(RESOURCES.map((r) => [r, Math.min(start.give[r], hand[r])])) as ResourceBag, want: start.want }
      : giving && hand[giving] > 0
        ? { give: { ...emptyBag(), [giving]: 1 }, want: emptyBag(), unfinished: true }
        : undefined,
    true,
  );
  const others = room.game!.players.filter((p) => p.id !== you).map((p) => p.id);
  const [to, setTo] = useState<number[]>(start ? start.to : others);
  const everyone = to.length === others.length;
  const name = (seat: number) => room.members[seat]?.name ?? `Player ${seat + 1}`;
  const toggle = (seat: number) => setTo((list) => (list.includes(seat) ? list.filter((s) => s !== seat) : [...list, seat]));
  const label = everyone ? 'Offer to everyone' : to.length === 1 ? `Offer to ${name(to[0])}` : `Offer to ${to.length} players`;
  return (
    <Modal title={start ? 'Change your offer' : 'Offer a trade'} onClose={onClose}>
      {start && <p className="muted small">Sending this replaces your offer, and everyone answers again.</p>}
      {terms.pickers(hand)}
      {others.length > 1 && (
        <div>
          <p className="muted small">Offer to</p>
          <div className="offer-to">
            {others.map((seat) => (
              <button
                key={seat}
                className={to.includes(seat) ? 'who on' : 'who'}
                aria-pressed={to.includes(seat)}
                onClick={() => toggle(seat)}
              >
                <span className="swatch" style={{ background: PLAYER_COLORS[seat].fill }} />
                {name(seat)}
              </button>
            ))}
            <button className="btn btn-small" onClick={() => setTo(everyone ? [] : others)}>
              {everyone ? 'Nobody' : 'Everyone'}
            </button>
          </div>
        </div>
      )}
      <button
        className="btn btn-primary btn-wide"
        disabled={!terms.ready || to.length === 0}
        onClick={() => {
          act({ type: 'offerTrade', player: you, give: terms.give, want: terms.want, ...(everyone ? {} : { to }) });
          onClose();
        }}
      >
        {to.length === 0 ? 'Choose who to offer to' : label}
      </button>
    </Modal>
  );
}

/** Answer an offer with different terms. Starts from the offer as it stands. */
function CounterDialog({
  from,
  start,
  open,
  hand,
  you,
  act,
  onClose,
}: {
  from: string;
  start: { give: ResourceBag; want: ResourceBag };
  /** The offer left one side as "anything", so this is the first real proposal, not a counter. */
  open: boolean;
  hand: ResourceBag;
  you: number;
  act(action: Action): void;
  onClose(): void;
}) {
  const terms = useTerms(start);
  const same = RESOURCES.every((r) => terms.give[r] === start.give[r] && terms.want[r] === start.want[r]);
  const short = RESOURCES.some((r) => terms.give[r] > hand[r]);
  return (
    <Modal title={open ? `Answer ${from}'s offer` : `Counter ${from}'s offer`} onClose={onClose}>
      <p className="muted small">
        {open ? 'Fill in the side left open.' : 'Change the trade to one you would take.'} {from} can accept it or turn it down.
      </p>
      {terms.pickers(hand)}
      <button
        className="btn btn-primary btn-wide"
        disabled={!terms.ready || same || short}
        onClick={() => {
          act({ type: 'counterTrade', player: you, give: terms.give, want: terms.want });
          onClose();
        }}
      >
        {short ? 'You do not have those cards' : same ? 'Change something first' : open ? 'Send offer' : 'Send counter-offer'}
      </button>
    </Modal>
  );
}

/** The open offer, shown to everyone at the table while it stands. */
export function TradePanel({
  room,
  act,
  onAutoDecline,
}: {
  room: RoomView;
  act(action: Action): void;
  /** Turn down every offer from this seat from now on, or stop doing so. */
  onAutoDecline(seat: number, on: boolean): void;
}) {
  const game = room.game!;
  const trade = game.trade;
  const [countering, setCountering] = useState(false);
  const [changing, setChanging] = useState(false);
  if (!trade) return null;
  const { you, legal } = room;
  const name = (seat: number) => room.members[seat]?.name ?? `Player ${seat + 1}`;
  const mine = trade.from === you;
  const asked = tradeAddressees(game);
  const askedMe = you !== null && asked.includes(you);
  const myAnswer = you === null ? undefined : trade.responses[you];
  const myCounter = you === null ? undefined : trade.counters[you];
  const canAccept = legal.some((a) => a.type === 'respondTrade' && a.accept);
  const canConfirm = (seat: number) => legal.some((a) => a.type === 'confirmTrade' && a.with === seat);
  const myHand = you === null ? null : (game.players[you].resources ?? null);
  // Nobody is left to wait for and nobody will take it: time to change the offer or drop it.
  const open = isOpenOffer(trade);
  const anything = (
    <span className="bag-item any" title="Anything: the other players say what they would trade">
      ? anything
    </span>
  );
  const auto = room.autoDecline.includes(trade.from);
  const autoToggle = (
    <button
      className="btn btn-small"
      title={auto ? undefined : `Every offer from ${name(trade.from)} is turned down for you without asking`}
      onClick={() => onAutoDecline(trade.from, !auto)}
    >
      {auto ? 'Stop auto-declining' : `Always decline ${name(trade.from)}`}
    </button>
  );
  const allDeclined = asked.every((seat) => trade.responses[seat] === false && !trade.counters[seat]);

  return (
    <>
    <section className="trade-panel card" aria-label="Trade offer">
      <div className="trade-terms">
        <span className="swatch" style={{ background: PLAYER_COLORS[trade.from].fill }} />
        <b>{mine ? 'You' : name(trade.from)}</b>
        <span>{mine ? 'give' : 'gives'}</span>
        {bagTotal(trade.give) > 0 ? <BagView bag={trade.give} /> : anything}
        <span>for</span>
        {bagTotal(trade.want) > 0 ? <BagView bag={trade.want} /> : anything}
      </div>

      <ul className="trade-answers">
        {asked.map((seat) => {
          const answer = trade.responses[seat];
          const counter = trade.counters[seat];
          return (
            <li key={seat} className={counter ? 'countered' : undefined}>
              <span className="swatch" style={{ background: PLAYER_COLORS[seat].fill }} />
              <span className="member-name">{seat === you ? 'You' : name(seat)}</span>
              {answer === undefined && <span className="tag">thinking</span>}
              {answer === false && !counter && <span className="tag tag-warn">no</span>}
              {counter && (
                <>
                  {/* A counter is stored from the offering player's side: they would give `give`. */}
                  <span className="muted small">would give</span>
                  <BagView bag={counter.want} />
                  <span className="muted small">for</span>
                  <BagView bag={counter.give} />
                </>
              )}
              {answer === true && !mine && <span className="tag tag-good">yes</span>}
              {mine && (answer === true || counter) && (
                <button
                  className="btn btn-primary btn-small"
                  disabled={!canConfirm(seat)}
                  title={canConfirm(seat) ? undefined : 'One of you no longer has the cards'}
                  onClick={() => act({ type: 'confirmTrade', player: you!, with: seat })}
                >
                  {counter ? 'Accept' : `Trade with ${name(seat)}`}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {mine && (
        <div className="trade-reply">
          {allDeclined && <span className="muted small">Everyone said no.</span>}
          <button className={allDeclined ? 'btn btn-primary' : 'btn btn-small'} onClick={() => setChanging(true)}>
            Change offer
          </button>
          <button className="btn btn-small" onClick={() => act({ type: 'cancelTrade', player: you! })}>
            Cancel offer
          </button>
        </div>
      )}
      {!mine && you !== null && !askedMe && <p className="muted small">This offer was not made to you.</p>}
      {askedMe && myAnswer === undefined && (
        <div className="trade-reply">
          {!open && (
            <button
              className="btn btn-primary"
              disabled={!canAccept}
              title={canAccept ? undefined : 'You do not have those cards'}
              onClick={() => act({ type: 'respondTrade', player: you!, accept: true })}
            >
              Accept
            </button>
          )}
          <button className={open ? 'btn btn-primary' : 'btn'} onClick={() => setCountering(true)}>
            {open ? 'Make an offer' : 'Counter'}
          </button>
          <button className="btn" onClick={() => act({ type: 'respondTrade', player: you!, accept: false })}>
            Decline
          </button>
          {autoToggle}
          {!open && !canAccept && <span className="muted small">You do not have those cards</span>}
        </div>
      )}
      {askedMe && myAnswer !== undefined && (
        <div className="trade-reply">
          <span className="muted small">
            {myCounter
              ? `You ${open ? 'made an offer' : 'countered'}. Waiting for ${name(trade.from)}.`
              : myAnswer
                ? `You said yes. Waiting for ${name(trade.from)} to choose.`
                : auto
                  ? `You auto-decline ${name(trade.from)}'s offers.`
                  : 'You said no.'}
          </span>
          <button className="btn btn-small" onClick={() => setCountering(true)}>
            {myCounter ? (open ? 'Change it' : 'Change counter') : open ? 'Make an offer' : 'Counter instead'}
          </button>
          {auto && autoToggle}
        </div>
      )}
    </section>
      {/* Outside the panel: the panel is shifted with a transform, which would trap a full-screen dialog inside it. */}
      {changing && mine && myHand && (
        <OfferDialog
          room={room}
          hand={myHand}
          you={you!}
          act={act}
          start={{ give: trade.give, want: trade.want, to: asked }}
          onClose={() => setChanging(false)}
        />
      )}
      {countering && askedMe && myHand && (
        <CounterDialog
          from={name(trade.from)}
          // Flipped to this player's side: they give what the offer asks for.
          start={myCounter ? { give: myCounter.want, want: myCounter.give } : { give: trade.want, want: trade.give }}
          open={open}
          hand={myHand}
          you={you!}
          act={act}
          onClose={() => setCountering(false)}
        />
      )}
    </>
  );
}
