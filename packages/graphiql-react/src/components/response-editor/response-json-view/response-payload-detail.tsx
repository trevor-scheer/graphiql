import { useEffect, useRef } from 'react';
import type * as Monaco from 'monaco-editor';
import { KEY_BINDINGS, URI_NAME } from '../../../constants';
import { useMonaco } from '../../../stores';
import type { ResponseStreamTimeline } from '../../../stores/execution';
import { cleanupDisposables } from '../../../utility';
import {
  createEditor,
  defaultEditorOptions,
  getOrCreateModel,
  onEditorContainerKeyDown,
} from '../../../utility/create-editor';
import { useGraphiQL, useGraphiQLActions } from '../../provider';
import { SegmentedControl } from '../../segmented-control';

export type ResponsePayloadMode = 'payload' | 'changes';

type ResponseStreamEntry = ResponseStreamTimeline['entries'][number];

const payloadModes: { value: ResponsePayloadMode; label: string }[] = [
  { value: 'payload', label: 'Payload' },
  { value: 'changes', label: 'Changes' },
];

const editorOptions: Monaco.editor.IEditorOptions = {
  readOnly: true,
  lineNumbers: 'off',
  wordWrap: 'on',
  contextmenu: false,
};

function PayloadEditor({
  hidden,
  sequence,
  json,
}: Pick<ResponseStreamEntry, 'sequence' | 'json'> & { hidden: boolean }) {
  const monaco = useMonaco(state => state.monaco);
  const uriInstanceId = useGraphiQL(state => state.uriInstanceId);
  const { run } = useGraphiQLActions();
  const containerRef = useRef<HTMLDivElement>(null!);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor>(null);
  const label = `Payload ${sequence} JSON`;

  useEffect(() => {
    if (!monaco) {
      return;
    }
    const model = getOrCreateModel({
      uri: `${uriInstanceId}${URI_NAME.responsePayload}`,
      value: '',
    });
    const editor = createEditor(containerRef, { ...editorOptions, model });
    editorRef.current = editor;
    const dispose = cleanupDisposables([
      editor.addAction({ ...KEY_BINDINGS.runQuery, run }),
      editor,
      model,
    ]);
    return () => {
      editorRef.current = null;
      dispose();
    };
  }, [monaco, uriInstanceId, run]);

  useEffect(() => {
    const editor = editorRef.current;
    if (editor) {
      editor.setValue(json);
      editor.updateOptions({ ariaLabel: label });
      editor.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
    }
  }, [monaco, uriInstanceId, run, json, label]);

  return (
    <div
      ref={containerRef}
      className="graphiql-response-stream-json"
      role="region"
      aria-label={label}
      tabIndex={0}
      onKeyDown={event =>
        onEditorContainerKeyDown(event, () => editorRef.current?.focus())
      }
      hidden={hidden}
    />
  );
}

function PayloadDiff({
  sequence,
  before,
  after,
}: { sequence: number } & Pick<
  NonNullable<ResponseStreamEntry['change']>,
  'before' | 'after'
>) {
  const monaco = useMonaco(state => state.monaco);
  const uriInstanceId = useGraphiQL(state => state.uriInstanceId);
  const { run } = useGraphiQLActions();
  const containerRef = useRef<HTMLDivElement>(null!);
  const editorRef = useRef<Monaco.editor.IStandaloneDiffEditor>(null);

  useEffect(() => {
    if (!monaco) {
      return;
    }
    const original = getOrCreateModel({
      uri: `${uriInstanceId}${URI_NAME.responseBefore}`,
      value: '',
    });
    const modified = getOrCreateModel({
      uri: `${uriInstanceId}${URI_NAME.responseAfter}`,
      value: '',
    });
    const editor = monaco.editor.createDiffEditor(containerRef.current, {
      ...defaultEditorOptions,
      ...editorOptions,
      originalEditable: false,
      renderSideBySide: false,
      renderMarginRevertIcon: false,
      renderOverviewRuler: false,
    });
    editor.setModel({ original, modified });
    editorRef.current = editor;
    const dispose = cleanupDisposables([
      editor.getModifiedEditor().addAction({ ...KEY_BINDINGS.runQuery, run }),
      editor,
      original,
      modified,
    ]);
    return () => {
      editorRef.current = null;
      dispose();
    };
  }, [monaco, uriInstanceId, run]);

  useEffect(() => {
    const editor = editorRef.current;
    if (editor) {
      const original = editor.getOriginalEditor();
      const modified = editor.getModifiedEditor();
      original.setValue(before);
      modified.setValue(after);
      const labels: Monaco.editor.IDiffEditorConstructionOptions = {
        originalAriaLabel: `Payload ${sequence} previous result`,
        modifiedAriaLabel: `Payload ${sequence} updated result`,
      };
      editor.updateOptions(labels);
      modified.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
    }
  }, [monaco, uriInstanceId, run, sequence, before, after]);

  return (
    <div
      ref={containerRef}
      className="graphiql-response-stream-diff"
      role="region"
      aria-label={`Payload ${sequence} changes`}
      tabIndex={0}
      onKeyDown={event =>
        onEditorContainerKeyDown(event, () =>
          editorRef.current?.getModifiedEditor().focus(),
        )
      }
    />
  );
}

export function ResponsePayloadDetail({
  entry,
  mode,
  onModeChange,
}: {
  entry: ResponseStreamEntry;
  mode: ResponsePayloadMode;
  onModeChange: (mode: ResponsePayloadMode) => void;
}) {
  const { sequence, json, change } = entry;
  const displayedChange = mode === 'changes' ? change : undefined;

  return (
    <div className="graphiql-response-payload-detail">
      {change && (
        <div className="graphiql-response-payload-toolbar">
          <SegmentedControl
            ariaLabel="Payload view"
            value={mode}
            options={payloadModes}
            onChange={onModeChange}
          />
        </div>
      )}
      <PayloadEditor
        sequence={sequence}
        json={json}
        hidden={Boolean(displayedChange)}
      />
      {displayedChange && (
        <PayloadDiff
          sequence={sequence}
          before={displayedChange.before}
          after={displayedChange.after}
        />
      )}
    </div>
  );
}
