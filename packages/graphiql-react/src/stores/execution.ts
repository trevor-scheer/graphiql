import {
  Fetcher,
  fillLeafs,
  formatError,
  formatResult,
  GetDefaultFieldNamesFn,
  getSelectedOperationName,
  isAsyncIterable,
  isObservable,
  Transport,
  TransportResponse,
  Unsubscribable,
} from '@graphiql/toolkit';
import {
  ExecutionResult,
  GraphQLError,
  print,
  type OperationDefinitionNode,
} from 'graphql';
import {
  getFragmentDependenciesForAST,
  getOperationFacts,
} from 'graphql-language-service';
import { monacoStore } from './monaco';
import setValue from 'set-value';
// The published package types only expose the default export.
// oxlint-disable-next-line import/no-named-as-default
import getValue from 'get-value';

import type { StateCreator } from 'zustand';
import { tryParseJSONC } from '../utility';
import { Range } from '../utility/monaco-ssr';
import { STORAGE_KEY } from '../constants';
import { resolveActiveOperation } from '../utility/active-operation';
import type { SlicesWithActions, MonacoEditor } from '../types';

export type ResponseView = 'json' | 'table';

const RESPONSE_VIEWS: readonly ResponseView[] = ['json', 'table'];
const MAX_STREAM_ENTRIES = 100;
const MAX_STREAM_BYTES = 1024 * 1024;
const MAX_STREAM_CHANGE_BYTES = 1024 * 1024;

interface ResponseStreamEntry {
  sequence: number;
  elapsedMs: number;
  json: string;
  bytes: number;
  hasErrors: boolean;
  change?: { before: string; after: string; bytes: number };
}

export interface ResponseStreamTimeline {
  runId: number;
  kind: 'incremental' | 'subscription';
  entries: readonly ResponseStreamEntry[];
  bytes: number;
  changeBytes: number;
  dropped: number;
  error?: string;
}

const byteLength = (value: string): number =>
  typeof TextEncoder === 'undefined'
    ? value.length
    : new TextEncoder().encode(value).length;

/**
 * Build a `TransportResponse` for the `Fetcher` path, where HTTP status and
 * headers are unobservable (the contract does not carry them). We populate
 * what we can measure from the JS side: timing and the formatted-body size.
 */
function buildFetcherFallbackResponse(
  body: ExecutionResult,
  startMs: number,
  formattedBody: string,
): TransportResponse {
  const errors = (body as { errors?: unknown } | null)?.errors;
  return {
    ok: !Array.isArray(errors) || errors.length === 0,
    body,
    timing: { totalMs: Date.now() - startMs },
    size: { response: byteLength(formattedBody) },
  };
}

function buildErrorResponse(
  errorText: string,
  startMs: number,
): TransportResponse {
  return {
    ok: false,
    body: {
      errors: [{ message: errorText }],
    } as unknown as ExecutionResult,
    timing: { totalMs: Date.now() - startMs },
    size: { response: byteLength(errorText) },
  };
}

export function isResponseView(value: unknown): value is ResponseView {
  return (
    typeof value === 'string' && RESPONSE_VIEWS.includes(value as ResponseView)
  );
}

export interface ExecutionSlice {
  /**
   * If there is currently a GraphQL request in-flight. For multipart
   * requests like subscriptions, this will be `true` while fetching the
   * first partial response and `false` while fetching subsequent batches.
   * @default false
   */
  isFetching: boolean;

  /**
   * Operation captured from the last dispatched document. While fetching or
   * subscribed, this identifies the request independently of editor changes.
   */
  executingOperation?: OperationDefinitionNode;

  /**
   * The full `TransportResponse` envelope from the most recent completed
   * request. With a `Transport`, this carries the real HTTP wire metadata
   * (status, headers, timing, size). With a `Fetcher`, only `timing` and
   * `size.response` can be populated; status/headers are unavailable
   * because the `Fetcher` contract does not carry them.
   * `null` before any request runs.
   *
   * @default null
   */
  lastResponse: TransportResponse | null;

  /**
   * Which view is active in the response pane.
   * @default 'json'
   */
  responseView: ResponseView;

  /**
   * Whether the user has dismissed the upgrade-to-`transport` banner in the
   * response pane. Persisted to storage.
   * @default false
   */
  transportUpgradeBannerDismissed: boolean;

  /**
   * Represents an active GraphQL subscription.
   *
   * For multipart operations such as subscriptions, this
   * will hold an `Unsubscribable` object while the request is in-flight. It
   * remains non-null until the operation completes or is manually unsubscribed.
   *
   * @remarks Use `subscription?.unsubscribe()` to cancel the request.
   * @default null
   */
  subscription: Unsubscribable | null;

  /**
   * Aborts the in-flight request sent through `transport`. For queries and
   * mutations this cancels the HTTP request outright. For streams it stays
   * armed for the whole lifetime as a backstop that kills the underlying HTTP
   * connection (e.g. a `multipart/mixed` incremental response) even if a link
   * in the iterator-disposal chain fails to forward `.return()`; primary
   * teardown is still `subscription`. `null` when nothing is in flight or
   * when using the deprecated `fetcher`, which has no cancellation mechanism.
   *
   * @default null
   */
  abortController: AbortController | null;

  /**
   * A function to determine which field leafs are automatically added when
   * trying to execute a query with missing selection sets. It will be called
   * with the `GraphQLType` for which fields need to be added.
   */
  getDefaultFieldNames?: GetDefaultFieldNamesFn;

  /**
   * @default 0
   */
  queryId: number;

  /**
   * A function which accepts GraphQL HTTP parameters and returns a `Promise`,
   * `Observable` or `AsyncIterable` that returns the GraphQL response in
   * parsed JSON format.
   *
   * @deprecated Pass a `transport` instead. The `Fetcher` contract cannot
   * surface HTTP wire metadata (status, headers, timing, size). See
   * `docs/migration/graphiql-6.0.0.md`.
   */
  fetcher?: Fetcher;

  /**
   * A `Transport` performs the GraphQL request and returns a `TransportResponse`
   * carrying the parsed body plus the real HTTP wire metadata (status, headers,
   * timing, size). Mutually exclusive with `fetcher`.
   */
  transport?: Transport;
}

export interface ExecutionActions {
  /**
   * Start a GraphQL request based on the current editor contents.
   */
  run(): void;

  /**
   * Stop the GraphQL request that is currently in-flight.
   */
  stop(): void;

  /**
   * Change which view is shown in the response pane.
   */
  setResponseView(view: ResponseView): void;

  /**
   * Mark the upgrade-to-`transport` banner as dismissed and persist the choice.
   */
  dismissTransportUpgradeBanner(): void;
}

type BaseExecutionProps = {
  getDefaultFieldNames?: GetDefaultFieldNamesFn;
};

/**
 * Pass exactly one of `fetcher` or `transport`. The two are mutually exclusive
 * at the type level; passing both is a compile error.
 *
 * Prefer `transport`: it lets GraphiQL surface real HTTP wire metadata
 * (status, headers, timing, size) in the response pane. `fetcher` is
 * deprecated, but continues to work for existing code.
 */
export type ExecutionProps = BaseExecutionProps &
  (
    | {
        /**
         * @deprecated Use `transport` instead. See
         * `docs/migration/graphiql-6.0.0.md`.
         */
        fetcher: Fetcher;
        transport?: never;
      }
    | { transport: Transport; fetcher?: never }
  );

type CreateExecutionSlice = (
  initial: Pick<
    ExecutionSlice,
    'getDefaultFieldNames' | 'fetcher' | 'transport'
  >,
) => StateCreator<
  SlicesWithActions,
  [],
  [],
  ExecutionSlice & {
    actions: ExecutionActions;
  }
>;

export const createExecutionSlice: CreateExecutionSlice =
  initial => (set, get) => {
    function getAutoCompleteLeafs() {
      const { queryEditor, schema, getDefaultFieldNames } = get();
      if (!queryEditor) {
        return;
      }
      const query = queryEditor.getValue();
      const { insertions, result = '' } = fillLeafs(
        schema,
        query,
        getDefaultFieldNames,
      );
      if (!insertions.length) {
        return result;
      }
      const model = queryEditor.getModel()!;

      // Save the current cursor position as an offset
      const selection = queryEditor.getSelection()!;
      const cursorIndex = model.getOffsetAt(selection.getPosition());

      // Replace entire content
      model.setValue(result);

      let added = 0;
      const decorations = insertions.map(({ index, string }) => {
        const start = model.getPositionAt(index + added);
        const end = model.getPositionAt(index + (added += string.length));
        return {
          range: new Range(
            start.lineNumber,
            start.column,
            end.lineNumber,
            end.column,
          ),
          options: {
            className: 'auto-inserted-leaf',
            hoverMessage: { value: 'Automatically added leaf fields' },
            isWholeLine: false,
          },
        };
      });

      // Create a decoration collection (initially empty)
      const decorationCollection = queryEditor.createDecorationsCollection([]);

      // Apply decorations
      decorationCollection.set(decorations);

      // Clear decorations after 7 seconds
      setTimeout(() => {
        decorationCollection.clear();
      }, 7000);

      // Adjust the cursor position based on insertions
      let newCursorIndex = cursorIndex;
      for (const { index, string } of insertions) {
        if (index < cursorIndex) {
          newCursorIndex += string.length;
        }
      }

      const newCursorPosition = model.getPositionAt(newCursorIndex);
      queryEditor.setPosition(newCursorPosition);

      return result;
    }

    return {
      ...initial,
      isFetching: false,
      lastResponse: null,
      responseView: 'json' as ResponseView,
      transportUpgradeBannerDismissed: false,
      subscription: null,
      abortController: null,
      queryId: 0,
      actions: {
        setResponseView(view: ResponseView) {
          const { storage } = get();
          storage.set(STORAGE_KEY.responseView, view);
          set({ responseView: view });
        },
        dismissTransportUpgradeBanner() {
          const { storage } = get();
          storage.set(STORAGE_KEY.transportUpgradeBannerDismissed, 'true');
          set({ transportUpgradeBannerDismissed: true });
        },
        stop() {
          const { subscription, abortController, queryId } = get();
          set({
            isFetching: false,
            subscription: null,
            abortController: null,
            // Teardown can itself trigger callbacks from the canceled run.
            queryId: queryId + 1,
          });
          try {
            subscription?.unsubscribe();
          } finally {
            abortController?.abort();
          }
        },
        async run() {
          const {
            externalFragments,
            headerEditor,
            queryEditor,
            responseEditor,
            variableEditor,
            actions,
            operationName,
            operations,
            schema,
            tabs,
            activeTabIndex,
            subscription,
            queryId,
            fetcher,
            transport,
          } = get();
          const activeTab = tabs[activeTabIndex];
          if (!queryEditor || !responseEditor || !activeTab) {
            return;
          }
          const tabId = activeTab.id;
          // If there's an active subscription, unsubscribe it and return
          if (subscription) {
            actions.stop();
            return;
          }

          // Parse the snapshot being sent, rather than content-change facts that
          // may still be waiting for the editor debounce.
          const displayedQuery = queryEditor.getValue();
          let query = getAutoCompleteLeafs() || displayedQuery;
          const previousSelection =
            activeTab.query === displayedQuery
              ? (activeTab.operationName ?? undefined)
              : operationName;
          const facts = getOperationFacts(schema, query, {
            experimentalFragmentArguments:
              monacoStore.getState().monacoGraphQL
                ?.experimentalFragmentArguments,
          });
          const selectedOperationName = getSelectedOperationName(
            operations,
            previousSelection,
            facts?.operations,
          );
          const documentAST = facts?.documentAST;
          actions.setOperationFacts({
            documentAST,
            operations: facts?.operations,
            operationName: selectedOperationName,
          });
          if (
            selectedOperationName &&
            selectedOperationName !== operationName
          ) {
            actions.setOperationName(selectedOperationName);
          }
          actions.updateActiveTabValues({
            query,
            operationName: selectedOperationName ?? null,
          });

          function setResponse(value: string): void {
            responseEditor?.setValue(value);
            actions.updateActiveTabValues({ response: value });
          }

          function setError(error: Error, editor?: MonacoEditor): void {
            if (!editor) {
              return;
            }
            const name =
              editor === variableEditor ? 'Variables' : 'Request headers';
            // Need to format since the response editor uses `json` language.
            // Make it explicit that this is a client-side validation error and
            // no request was sent, so it is not mistaken for a server response.
            setResponse(
              formatError({
                message: `Request not sent. ${name} ${error.message}`,
              }),
            );
          }

          const newQueryId = queryId + 1;
          set(({ responseStreamsByTab }) => {
            if (!responseStreamsByTab.has(tabId)) {
              return { queryId: newQueryId };
            }
            const streams = new Map(responseStreamsByTab);
            streams.delete(tabId);
            return { queryId: newQueryId, responseStreamsByTab: streams };
          });

          let variables: Record<string, unknown> | undefined;
          try {
            variables = tryParseJSONC(variableEditor?.getValue());
          } catch (error) {
            setError(error as Error, variableEditor);
            return;
          }
          let headers: Record<string, unknown> | undefined;
          try {
            headers = tryParseJSONC(headerEditor?.getValue());
          } catch (error) {
            setError(error as Error, headerEditor);
            return;
          }
          const fragmentDependencies = documentAST
            ? getFragmentDependenciesForAST(documentAST, externalFragments)
            : [];
          if (fragmentDependencies.length) {
            query +=
              '\n' + fragmentDependencies.map(node => print(node)).join('\n');
          }

          setResponse('');
          const executingOperation = resolveActiveOperation(
            facts?.operations,
            selectedOperationName,
          );
          const isSubscription =
            executingOperation?.operation === 'subscription';
          set({
            isFetching: true,
            executingOperation,
          });
          const fetchStartMs = Date.now();
          const streamStartMs = performance.now();
          let timeline: ResponseStreamTimeline | undefined;
          let isStreamingSource = false;
          // Populated for the `transport` path; read from the `catch` block
          // to tell a user-initiated `stop()` apart from a genuine request
          // failure.
          let controller: AbortController | undefined;

          function streamUpdate() {
            if (!timeline) {
              return {};
            }
            return {
              responseStreamsByTab: new Map(get().responseStreamsByTab).set(
                tabId,
                timeline,
              ),
            };
          }

          function handleError(error: unknown) {
            if (controller?.signal.aborted || newQueryId !== get().queryId) {
              return;
            }
            const errorText = formatError(error);
            if (timeline) {
              const message =
                error instanceof Error ? error.message : errorText;
              timeline = { ...timeline, error: message.slice(0, 1024) };
            }
            set({
              ...streamUpdate(),
              isFetching: false,
              lastResponse: buildErrorResponse(errorText, fetchStartMs),
              subscription: null,
              abortController: null,
            });
            setResponse(errorText);
          }

          try {
            const fullResponse: ExecutionResult = {};
            let mergedJson = '';
            const handleResponse = (
              result: ExecutionResult | IncrementalResult[],
              envelope?: TransportResponse,
            ) => {
              // A different query was dispatched in the meantime, so don't
              // show the results of this one.
              if (newQueryId !== get().queryId) {
                return;
              }

              const multipart =
                Array.isArray(result) || isIncrementalPayload(result);
              const parts = Array.isArray(result) ? result : [result];
              if (
                timeline ||
                multipart ||
                (isStreamingSource && isSubscription)
              ) {
                timeline = appendStreamPayloads(
                  timeline ?? {
                    runId: newQueryId,
                    kind: isSubscription ? 'subscription' : 'incremental',
                    entries: [],
                    bytes: 0,
                    changeBytes: 0,
                    dropped: 0,
                  },
                  parts,
                  performance.now() - streamStartMs,
                );
              }

              let formattedBody: string;
              let mergedBody: ExecutionResult;
              if (multipart) {
                const sequences =
                  timeline?.kind === 'incremental'
                    ? new Set(timeline.entries.map(entry => entry.sequence))
                    : undefined;
                const latestSequence = timeline
                  ? timeline.entries.length + timeline.dropped
                  : 0;
                let before: string | undefined = mergedJson;
                let after: string | undefined;
                for (const [index, part] of parts.entries()) {
                  mergeIncrementalResult(fullResponse, part);
                  const sequence = latestSequence - parts.length + index + 1;
                  // Only serialize intermediate results needed by a retained
                  // payload or by the payload that follows it.
                  after =
                    sequences?.has(sequence) || sequences?.has(sequence + 1)
                      ? formatResult(fullResponse)
                      : undefined;
                  if (
                    before !== undefined &&
                    after !== undefined &&
                    timeline &&
                    sequences?.has(sequence)
                  ) {
                    timeline = retainStreamChange(
                      timeline,
                      sequence,
                      before,
                      after,
                    );
                  }
                  before = after;
                }
                mergedBody = fullResponse;
                formattedBody = after ?? formatResult(fullResponse);
                mergedJson = formattedBody;
              } else {
                mergedBody = result;
                formattedBody = formatResult(result);
                if (timeline?.kind === 'incremental') {
                  const sequence = timeline.entries.length + timeline.dropped;
                  if (timeline.entries.at(-1)?.sequence === sequence) {
                    timeline = retainStreamChange(
                      timeline,
                      sequence,
                      mergedJson,
                      formattedBody,
                    );
                  }
                  mergedJson = formattedBody;
                }
              }

              set({
                ...streamUpdate(),
                isFetching: false,
                lastResponse:
                  envelope ??
                  buildFetcherFallbackResponse(
                    mergedBody,
                    fetchStartMs,
                    formattedBody,
                  ),
              });
              setResponse(formattedBody);
            };

            if (transport) {
              // Cancel any request a previous run left in flight — its catch
              // sees the aborted signal and stays silent.
              get().abortController?.abort();
              controller = new AbortController();
              set({ abortController: controller });
              const result = transport.send({
                query,
                variables,
                operationName: selectedOperationName,
                headers: headers as Record<string, string> | undefined,
                signal: controller.signal,
              });

              if (isAsyncIterable(result)) {
                isStreamingSource = true;
                // Capture the iterator once so `unsubscribe` disposes the
                // iterator actually driving the loop —
                // `result[Symbol.asyncIterator]()` mints a fresh, independent
                // iterator on every call (see `transport-hooks.ts#wrap`). The
                // one-shot iterable below feeds `for await` that same
                // iterator while preserving the loop's automatic `.return()`
                // on abrupt completion (e.g. a throwing response handler).
                // `abortController` stays armed as an HTTP-level backstop for
                // the whole stream — see its field doc.
                const it = (result as AsyncIterable<TransportResponse>)[
                  Symbol.asyncIterator
                ]();
                const newSubscription = {
                  unsubscribe: () => it.return?.(),
                };
                set({ subscription: newSubscription });
                for await (const tr of { [Symbol.asyncIterator]: () => it }) {
                  handleResponse(tr.body, tr);
                }
                if (newQueryId === get().queryId) {
                  set({
                    isFetching: false,
                    subscription: null,
                    abortController: null,
                  });
                }
              } else {
                const tr = await result;
                handleResponse(tr.body, tr);
                if (newQueryId === get().queryId) {
                  set({ abortController: null });
                }
              }
            } else if (fetcher) {
              const fetch = fetcher(
                { query, variables, operationName: selectedOperationName },
                { headers, documentAST },
              );

              const value = await fetch;
              if (newQueryId !== get().queryId) {
                return;
              }
              if (isObservable(value)) {
                isStreamingSource = true;
                let finished = false;
                let observableSubscription: Unsubscribable | undefined;
                observableSubscription = value.subscribe({
                  next(result) {
                    if (finished) {
                      return;
                    }
                    try {
                      handleResponse(result);
                    } catch (error) {
                      finished = true;
                      handleError(error);
                      observableSubscription?.unsubscribe();
                    }
                  },
                  error(error: unknown) {
                    finished = true;
                    handleError(error);
                  },
                  complete() {
                    finished = true;
                    if (newQueryId === get().queryId) {
                      set({ isFetching: false, subscription: null });
                    }
                  },
                });
                if (finished || newQueryId !== get().queryId) {
                  observableSubscription.unsubscribe();
                } else {
                  set({ subscription: observableSubscription });
                }
              } else if (isAsyncIterable(value)) {
                isStreamingSource = true;
                // Same iterator capture + one-shot iterable as the
                // `transport` path above.
                const it = value[Symbol.asyncIterator]();
                const newSubscription = {
                  unsubscribe: () => it.return?.(),
                };
                set({ subscription: newSubscription });
                for await (const result of {
                  [Symbol.asyncIterator]: () => it,
                }) {
                  handleResponse(result);
                }
                if (newQueryId === get().queryId) {
                  set({ isFetching: false, subscription: null });
                }
              } else {
                handleResponse(value);
              }
            } else {
              throw new Error(
                'No fetcher or transport configured on `GraphiQLProvider`.',
              );
            }
          } catch (error) {
            handleError(error);
          }
        },
      },
    };
  };

interface IncrementalResult {
  data?: Record<string, unknown> | null;
  errors?: ReadonlyArray<GraphQLError>;
  extensions?: Record<string, unknown>;
  hasNext?: boolean;
  path?: ReadonlyArray<string | number>;
  incremental?: ReadonlyArray<IncrementalResult>;
  label?: string;
  items?: ReadonlyArray<Record<string, unknown>> | null;
  pending?: ReadonlyArray<{ id: string; path: ReadonlyArray<string | number> }>;
  completed?: ReadonlyArray<{
    id: string;
    errors?: ReadonlyArray<GraphQLError>;
  }>;
  id?: string;
  subPath?: ReadonlyArray<string | number>;
}

function isIncrementalPayload(payload: IncrementalResult): boolean {
  return (
    typeof payload?.hasNext === 'boolean' ||
    Array.isArray(payload?.path) ||
    Array.isArray(payload?.incremental) ||
    Array.isArray(payload?.pending) ||
    Array.isArray(payload?.completed)
  );
}

function hasPayloadErrors(payload: IncrementalResult): boolean {
  return Boolean(
    payload.errors?.length ||
    payload.incremental?.some(hasPayloadErrors) ||
    payload.completed?.some(result => result.errors?.length),
  );
}

function appendStreamPayloads(
  timeline: ResponseStreamTimeline,
  payloads: readonly IncrementalResult[],
  elapsedMs: number,
): ResponseStreamTimeline {
  const entries = [...timeline.entries];
  let { bytes, changeBytes, dropped } = timeline;
  let sequence = entries.length + dropped;
  for (const payload of payloads) {
    sequence++;
    // Serializing now keeps later merges from changing the original payload.
    const json = formatResult(payload);
    const size = byteLength(json);
    if (size > MAX_STREAM_BYTES) {
      dropped++;
      continue;
    }
    while (
      entries.length >= MAX_STREAM_ENTRIES ||
      bytes + size > MAX_STREAM_BYTES
    ) {
      const removed = entries.shift()!;
      bytes -= removed.bytes;
      changeBytes -= removed.change?.bytes ?? 0;
      dropped++;
    }
    entries.push({
      sequence,
      elapsedMs,
      json,
      bytes: size,
      hasErrors: hasPayloadErrors(payload),
    });
    bytes += size;
  }
  return { ...timeline, entries, bytes, changeBytes, dropped };
}

function retainStreamChange(
  timeline: ResponseStreamTimeline,
  sequence: number,
  before: string,
  after: string,
): ResponseStreamTimeline {
  if (before.length + after.length > MAX_STREAM_CHANGE_BYTES) {
    return timeline;
  }
  const bytes = byteLength(before) + byteLength(after);
  if (bytes > MAX_STREAM_CHANGE_BYTES) {
    return timeline;
  }
  // Drop historical comparisons independently so the raw payloads stay usable.
  const entries = timeline.entries.slice();
  const index = entries.findIndex(entry => entry.sequence === sequence);
  let changeBytes = timeline.changeBytes + bytes;
  for (const [i, entry] of entries.entries()) {
    if (changeBytes <= MAX_STREAM_CHANGE_BYTES) {
      break;
    }
    if (entry.change) {
      changeBytes -= entry.change.bytes;
      entries[i] = { ...entry, change: undefined };
    }
  }
  entries[index] = { ...entries[index]!, change: { before, after, bytes } };
  return { ...timeline, entries, changeBytes };
}

const pathsMap = new WeakMap<
  ExecutionResult,
  Map<string, ReadonlyArray<string | number>>
>();

/**
 * @param executionResult - The complete execution result object which will be
 * mutated by merging the contents of the incremental result.
 * @param incrementalResult - The incremental result that will be merged into the
 * complete execution result.
 */
function mergeIncrementalResult(
  executionResult: IncrementalResult,
  incrementalResult: IncrementalResult,
): void {
  let path: ReadonlyArray<string | number> | undefined = [
    'data',
    ...(incrementalResult.path ?? []),
  ];

  for (const result of [executionResult, incrementalResult]) {
    if (result.pending) {
      let paths = pathsMap.get(executionResult);
      if (paths === undefined) {
        paths = new Map();
        pathsMap.set(executionResult, paths);
      }

      for (const { id, path: pendingPath } of result.pending) {
        paths.set(id, ['data', ...pendingPath]);
      }
    }
  }

  const { items, data, id } = incrementalResult;
  if (items) {
    if (id) {
      path = pathsMap.get(executionResult)?.get(id);
      if (path === undefined) {
        throw new Error('Invalid incremental delivery format.');
      }

      const list = getValue(executionResult, path.join('.'));
      list.push(...items);
    } else {
      path = ['data', ...(incrementalResult.path ?? [])];
      for (const item of items) {
        setValue(executionResult, path.join('.'), item);
        // Increment the last path segment (the array index) to merge the next item at the next index
        // @ts-expect-error -- (path[path.length - 1] as number)++ breaks react compiler
        path[path.length - 1]++;
      }
    }
  }
  if (data) {
    if (id) {
      path = pathsMap.get(executionResult)?.get(id);
      if (path === undefined) {
        throw new Error('Invalid incremental delivery format.');
      }
      const { subPath } = incrementalResult;
      if (subPath !== undefined) {
        path = [...path, ...subPath];
      }
    }
    setValue(executionResult, path.join('.'), data, {
      merge: true,
    });
  }

  if (incrementalResult.errors) {
    executionResult.errors ||= [];
    (executionResult.errors as GraphQLError[]).push(
      ...incrementalResult.errors,
    );
  }

  if (incrementalResult.extensions) {
    setValue(executionResult, 'extensions', incrementalResult.extensions, {
      merge: true,
    });
  }

  if (incrementalResult.incremental) {
    for (const incrementalSubResult of incrementalResult.incremental) {
      mergeIncrementalResult(executionResult, incrementalSubResult);
    }
  }

  if (incrementalResult.completed) {
    // Remove tracking and add additional errors
    for (const { id: completedId, errors } of incrementalResult.completed) {
      pathsMap.get(executionResult)?.delete(completedId);
      if (errors) {
        executionResult.errors ||= [];
        (executionResult.errors as GraphQLError[]).push(...errors);
      }
    }
  }
}
