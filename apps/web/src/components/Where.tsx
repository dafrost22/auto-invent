import { useId, useState } from 'react';
import { placeName } from '../lib/format';
import { useStore } from '../lib/store';

/**
 * Whether an event with no venue should ask for one. A meeting, event or party at a campus
 * property does: the property is a small city. A stadium or the airport is its own answer, and
 * a personal block ("back at the hotel") or a flight doesn't need a room.
 */
export function needsVenue(placeKind: string | undefined, kind: string | undefined): boolean {
  return placeKind === 'property' && (kind === 'meeting' || kind === 'event' || kind === 'party');
}

/**
 * Where an event is. A property isn't a location (each one holds dozens of venues, restaurants
 * and rooms), so the venue or room leads, and an event that doesn't have one asks for it right
 * here. Tapping a venue changes it. It's a label, not a plan change, so it saves at once.
 */
export function Where({ commitmentId, placeId, compact = false }: { commitmentId: string; placeId: string; compact?: boolean }) {
  const world = useStore((s) => s.world);
  const commitment = useStore((s) => s.request?.commitments.find((c) => c.id === commitmentId));
  const room = commitment?.room;
  const setRoom = useStore((s) => s.setCommitmentRoom);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const field = useId();
  const place = placeName(world, placeId);

  if (editing) {
    return (
      <form
        className="where-edit"
        onSubmit={(e) => {
          e.preventDefault();
          setRoom(commitmentId, text);
          setEditing(false);
        }}
      >
        <label className="sr-only" htmlFor={field}>
          Venue or room at {place}
        </label>
        <input
          id={field}
          className="input"
          autoFocus
          value={text}
          maxLength={80}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setEditing(false);
            }
          }}
          placeholder={`Venue, restaurant or room at ${place}`}
        />
        <button className="btn small primary" type="submit">
          Save
        </button>
        <button className="btn small quiet" type="button" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </form>
    );
  }

  const open = () => {
    setText(room ?? '');
    setEditing(true);
  };
  return room ? (
    <span className="where">
      <button className="where-room" onClick={open} title="Change the venue or room">
        {room}
      </button>{' '}
      <span className="place">{place}</span>
    </span>
  ) : (
    <span className="where">
      <span className="place">{place}</span>
      {needsVenue(world.places.get(placeId)?.kind, commitment?.kind) && (
        <button className="where-ask" onClick={open} title="Add the venue, restaurant or room">
          {compact ? 'Where?' : `Where in ${place}?`}
        </button>
      )}
    </span>
  );
}
