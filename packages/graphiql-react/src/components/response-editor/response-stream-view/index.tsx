import { useEffect, useId, useRef } from 'react';
import type { ResponseStreamTimeline } from '../../../stores/execution';
import './index.css';

type ResponseStreamEntry = ResponseStreamTimeline['entries'][number];

type ResponseStreamViewProps = {
  stream: ResponseStreamTimeline;
  selectedEntry: ResponseStreamEntry | undefined;
  onSelect: (sequence: number) => void;
};

export function ResponseStreamView({
  stream,
  selectedEntry,
  onSelect,
}: ResponseStreamViewProps) {
  const name = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLLabelElement>(null);
  const jsonRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const json = jsonRef.current;
    if (json) {
      json.scrollTop = 0;
      json.scrollLeft = 0;
    }
    const list = listRef.current;
    const selected = selectedRef.current;
    if (list && selected) {
      const top = selected.offsetTop;
      const bottom = top + selected.offsetHeight;
      list.scrollTop = Math.min(
        top,
        Math.max(list.scrollTop, bottom - list.clientHeight),
      );
    }
  }, [selectedEntry]);

  return (
    <div className="graphiql-response-stream">
      {stream.error && (
        <p className="graphiql-response-stream-error" role="alert">
          Stream failed. {stream.error}
        </p>
      )}
      {stream.dropped > 0 && (
        <p className="graphiql-response-stream-dropped" role="status">
          {stream.dropped} {stream.dropped === 1 ? 'payload' : 'payloads'}{' '}
          omitted by the retention limit.
        </p>
      )}
      {selectedEntry ? (
        <div className="graphiql-response-stream-content">
          <div
            ref={listRef}
            className="graphiql-response-stream-list"
            role="radiogroup"
            aria-label="Stream payloads"
          >
            {stream.entries.map(({ sequence, elapsedMs, hasErrors }) => {
              const selected = selectedEntry.sequence === sequence;
              const elapsed =
                elapsedMs < 1000
                  ? `${Math.round(elapsedMs)} ms`
                  : `${(elapsedMs / 1000).toFixed(2)} s`;
              return (
                <label
                  key={sequence}
                  ref={selected ? selectedRef : undefined}
                  className="graphiql-response-stream-entry"
                >
                  <input
                    className="graphiql-response-stream-input"
                    type="radio"
                    name={name}
                    aria-label={`Payload ${sequence}, +${elapsed}${hasErrors ? ', errors' : ''}`}
                    checked={selected}
                    onChange={() => onSelect(sequence)}
                    onClick={selected ? () => onSelect(sequence) : undefined}
                  />
                  <span>#{sequence}</span>
                  <span className="graphiql-response-stream-time">
                    +{elapsed}
                  </span>
                  {hasErrors && (
                    <span className="graphiql-response-stream-entry-error">
                      Errors
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          <pre
            ref={jsonRef}
            className="graphiql-response-stream-json"
            role="region"
            aria-label={`Payload ${selectedEntry.sequence} JSON`}
            tabIndex={0}
          >
            <code>{selectedEntry.json}</code>
          </pre>
        </div>
      ) : (
        <p className="graphiql-response-stream-empty">No payloads retained.</p>
      )}
    </div>
  );
}
