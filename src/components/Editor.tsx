import { useRef, useEffect, useCallback } from 'react';
import MonacoEditor, { OnMount, BeforeMount } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { monaco as monacoApi } from '../editor/monacoSetup';
import { useStore } from '../store';
import { api } from '../services/api';
import { registerOcamlLanguage } from '../editor/registerOcaml';
import { DebugBar } from './DebugBar';
import { analyze } from '../interpreter';
import type { Analysis } from '../interpreter';
import type { Diagnostic } from '../types';

// Re-export for backward compatibility
export { registerOcamlLanguage } from '../editor/registerOcaml';

/** Owner of the markers produced by the in-browser type checker and interpreter. */
const MARKER_OWNER = 'ocaml';

function toMarker(diagnostic: Diagnostic, severity: number): editor.IMarkerData {
  const { line } = diagnostic;
  return {
    severity,
    startLineNumber: line,
    startColumn: diagnostic.column || 1,
    endLineNumber: diagnostic.endLine || line,
    endColumn: diagnostic.endColumn || 1000,
    message: diagnostic.message,
  };
}

function toMarkers(errors: Diagnostic[], warnings: Diagnostic[] = []): editor.IMarkerData[] {
  // A message about no place in particular, such as an interruption, is only in the console.
  const located = (d: Diagnostic) => d.line > 0;
  return [
    ...errors.filter(located).map((e) => toMarker(e, monacoApi.MarkerSeverity.Error)),
    ...warnings.filter(located).map((w) => toMarker(w, monacoApi.MarkerSeverity.Warning)),
  ];
}

/** The analysis of the last source seen, so hovering does not re-check unchanged code. */
let lastAnalysis: { code: string; analysis: Analysis } | null = null;

function analyzeCached(code: string): Analysis {
  if (lastAnalysis?.code !== code) lastAnalysis = { code, analysis: analyze(code) };
  return lastAnalysis.analysis;
}

const isOcamlFile = (filename: string) => /\.mli?$/.test(filename);

interface EditorProps {
  onRun?: () => void;
  onDebug?: () => void;
}

export function Editor({ onRun, onDebug }: EditorProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const onRunRef = useRef(onRun);
  const onDebugRef = useRef(onDebug);
  const stepDecorationsRef = useRef<editor.IEditorDecorationsCollection | null>(null);
  const {
    currentProject, activeFile, updateFileContent, editorFontSize,
    executionResult, theme, debugState, debugFile,
  } = useStore();

  const content = currentProject?.files[activeFile]?.content || '';

  useEffect(() => {
    onRunRef.current = onRun;
    onDebugRef.current = onDebug;
  }, [onRun, onDebug]);

  const handleEditorBeforeMount: BeforeMount = (monaco) => {
    registerOcamlLanguage(monaco);
  };

  const handleEditorMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;

    // Key bindings
    editor.addAction({
      id: 'run-code',
      label: 'Run Code',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      run: () => onRunRef.current?.(),
    });

    editor.addAction({
      id: 'save-project',
      label: 'Save Project',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => useStore.getState().saveProject(),
    });

    editor.addAction({
      id: 'step-forward',
      label: 'Run Step by Step / Next Step',
      keybindings: [monaco.KeyCode.F10],
      run: () => {
        const { debugState, stepDebug } = useStore.getState();
        if (debugState) stepDebug(1);
        else onDebugRef.current?.();
      },
    });

    editor.addAction({
      id: 'step-back',
      label: 'Previous Step',
      keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F10],
      run: () => useStore.getState().stepDebug(-1),
    });

    // Hover shows the type under the cursor: from Merlin when a backend
    // provides it, otherwise from the in-browser type checker.
    monaco.languages.registerHoverProvider('ocaml', {
      provideHover: async (model: any, position: any) => {
        const caps = useStore.getState().capabilities;
        if (!caps.merlin) {
          if (!isOcamlFile(useStore.getState().activeFile)) return null;
          const found = analyzeCached(model.getValue()).typeAt(position.lineNumber, position.column);
          if (!found) return null;
          return {
            range: new monaco.Range(found.loc.line, found.loc.column, found.loc.endLine, found.loc.endColumn),
            contents: [{ value: '```ocaml\n' + found.type + '\n```' }],
          };
        }
        try {
          const code = model.getValue();
          const result = await api.merlinType(code, { line: position.lineNumber, column: position.column - 1 });
          if (result.backend && result.type) {
            return {
              contents: [{ value: `**Type:** \`${result.type}\`` }],
            };
          }
        } catch {}
        return null;
      },
    });

    // Debounced error checking while typing: Merlin when available, otherwise
    // the in-browser type checker.
    let merlinTimer: ReturnType<typeof setTimeout> | null = null;
    editor.onDidChangeModelContent(() => {
      if (merlinTimer) clearTimeout(merlinTimer);
      merlinTimer = setTimeout(async () => {
        const caps = useStore.getState().capabilities;
        const model = editor.getModel();
        if (!model) return;
        if (!caps.merlin) {
          const analysis = isOcamlFile(useStore.getState().activeFile) ? analyzeCached(model.getValue()) : null;
          monaco.editor.setModelMarkers(
            model, MARKER_OWNER, analysis ? toMarkers(analysis.errors, analysis.warnings) : [],
          );
          return;
        }
        try {
          const result = await api.merlinErrors(model.getValue());
          if (result.backend && result.errors.length > 0) {
            const markers = result.errors.map((e: any) => ({
              severity: e.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
              startLineNumber: e.line || 1,
              startColumn: (e.column || 0) + 1,
              endLineNumber: e.endLine || e.line || 1,
              endColumn: (e.endColumn || 1000) + 1,
              message: e.message,
              source: 'merlin',
            }));
            monaco.editor.setModelMarkers(model, 'merlin', markers);
          } else {
            monaco.editor.setModelMarkers(model, 'merlin', []);
          }
        } catch {
          // Merlin error check failed silently
        }
      }, useStore.getState().capabilities.merlin ? 1000 : 400);
    });

    editor.focus();
  };

  // Update markers when execution result changes
  useEffect(() => {
    if (!editorRef.current) return;

    const model = editorRef.current.getModel();
    if (!model) return;

    monacoApi.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      executionResult ? toMarkers(executionResult.errors ?? [], executionResult.warnings) : [],
    );
  }, [executionResult]);

  // Highlight the step the program is stopped at
  const step = debugFile === activeFile ? debugState?.step : null;
  useEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;
    stepDecorationsRef.current?.clear();
    if (!step) return;
    const kind = step.kind === 'return' ? 'debug-step-return' : 'debug-step';
    stepDecorationsRef.current = instance.createDecorationsCollection([
      {
        range: new monacoApi.Range(step.line, 1, step.line, 1),
        options: { isWholeLine: true, className: 'debug-line', glyphMarginClassName: 'debug-arrow' },
      },
      {
        range: new monacoApi.Range(step.line, step.column, step.endLine, step.endColumn),
        options: { className: kind },
      },
    ]);
    instance.revealLineInCenterIfOutsideViewport(step.line);
  }, [step]);

  const handleChange = useCallback((value: string | undefined) => {
    if (value !== undefined && activeFile) {
      if (value !== useStore.getState().currentProject?.files[activeFile]?.content) {
        useStore.getState().stopDebug(); // the steps no longer match the text
      }
      updateFileContent(activeFile, value);
    }
  }, [activeFile, updateFileContent]);

  if (!activeFile || !currentProject?.files[activeFile]) {
    return (
      <div className="flex-1 flex items-center justify-center text-t-faint">
        <div className="text-center">
          <div className="text-4xl mb-4">🐫</div>
          <p className="text-lg font-medium">No file open</p>
          <p className="text-sm mt-1">Select a file from the sidebar or create a new one</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {debugState && <DebugBar />}
      <div className="flex-1 min-h-0">
        <MonacoEditor
          language="ocaml"
          theme={theme === 'dark' ? 'caraml-dark' : 'caraml-light'}
          value={content}
          onChange={handleChange}
          beforeMount={handleEditorBeforeMount}
          onMount={handleEditorMount}
          options={{
            fontSize: editorFontSize,
            fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
            fontLigatures: true,
            minimap: { enabled: true, scale: 1 },
            scrollBeyondLastLine: false,
            smoothScrolling: true,
            cursorBlinking: 'smooth',
            cursorSmoothCaretAnimation: 'on',
            renderLineHighlight: 'all',
            lineNumbers: 'on',
            lineDecorationsWidth: 10,
            lineNumbersMinChars: 3,
            glyphMargin: true,
            folding: true,
            foldingStrategy: 'indentation',
            automaticLayout: true,
            tabSize: 4,
            insertSpaces: true,
            detectIndentation: false,
            wordWrap: 'off',
            padding: { top: 12, bottom: 12 },
            suggestOnTriggerCharacters: true,
            quickSuggestions: true,
            acceptSuggestionOnCommitCharacter: true,
            snippetSuggestions: 'top',
            bracketPairColorization: { enabled: true },
            guides: {
              bracketPairs: true,
              indentation: true,
            },
            scrollbar: {
              verticalScrollbarSize: 8,
              horizontalScrollbarSize: 8,
            },
            overviewRulerBorder: false,
          }}
        />
      </div>
    </div>
  );
}
