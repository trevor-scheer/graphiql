import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { ResponseStreamTimeline } from '../../../stores/execution';
import './index.css';

type ResponseStreamEntry = ResponseStreamTimeline['entries'][number];

type ResponseJsonViewProps = {
  hidden: boolean;
  stream: ResponseStreamTimeline | undefined;
  selectedEntry: ResponseStreamEntry | undefined;
  onSelect: (sequence?: number) => void;
  children: ReactNode;
};

export function ResponseJsonView({
  hidden,
  stream,
  selectedEntry,
  onSelect,
  children,
}: ResponseJsonViewProps) {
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
      const defaultRowHeight = list.firstElementChild?.clientHeight ?? 0;
      list.scrollTop = Math.min(
        top - defaultRowHeight,
        Math.max(list.scrollTop, bottom - list.clientHeight),
      );
    }
  }, [selectedEntry]);

  return (
    <div className="graphiql-response-json" hidden={hidden}>
      {stream?.error && (
        <p className="graphiql-response-stream-error" role="alert">
          Stream failed. {stream.error}
        </p>
      )}
      {stream && stream.dropped > 0 && (
        <p className="graphiql-response-stream-dropped" role="status">
          {stream.dropped} {stream.dropped === 1 ? 'payload' : 'payloads'}{' '}
          omitted by the retention limit.
        </p>
      )}
      <div className="graphiql-response-json-content">
        {stream && (
          <div
            ref={listRef}
            className="graphiql-response-stream-list"
            role="radiogroup"
            aria-label="Response payloads"
          >
            <label className="graphiql-response-stream-entry graphiql-response-stream-default">
              <input
                className="graphiql-response-stream-input"
                type="radio"
                name={name}
                checked={selectedEntry === undefined}
                onChange={() => onSelect()}
              />
              {stream.kind === 'subscription'
                ? 'Latest event'
                : 'Merged result'}
            </label>
            {stream.entries.map(({ sequence, elapsedMs, hasErrors }) => {
              const selected = selectedEntry?.sequence === sequence;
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
        )}
        {children}
        {selectedEntry && (
          <pre
            ref={jsonRef}
            className="graphiql-response-stream-json"
            role="region"
            aria-label={`Payload ${selectedEntry.sequence} JSON`}
            tabIndex={0}
          >
            <code>{selectedEntry.json}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
