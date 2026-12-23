// ── User Types ──────────────────────────────────────────────────────────────
export interface User {
  id: string;
  username: string;
  email: string;
  avatar_color: string;
  ui_prefs?: UserUiPreferences;
  created_at?: string;
}

export interface UserUiPreferences {
  panelWidths?: {
    fileTree?: number;
    memory?: number;
  };
}

// ── Project Types ───────────────────────────────────────────────────────────
export interface ProjectFile {
  content: string;
  language: string;
}

export interface ProjectFiles {
  [filename: string]: ProjectFile;
}

export interface Project {
  id: string;
  user_id?: string;
  name: string;
  description: string;
  files: ProjectFiles;
  share_id?: string;
  is_public?: number;
  last_opened_file?: string;
  author_name?: string;
  is_owner?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProjectListItem {
  id: string;
  name: string;
  description: string;
  is_public: number;
  share_id?: string;
  last_opened_file?: string;
  created_at: string;
  updated_at: string;
}

// ── Interpreter Types ───────────────────────────────────────────────────────
export interface VariableInfo {
  name: string;
  value: string;
  type: string;
}

/** What a variable or a field of a block contains: an immediate value, or a pointer to a block. */
export interface MemorySlot {
  text: string;
  target?: number;
}

export interface MemoryVariable {
  name: string;
  type: string;
  slot: MemorySlot;
}

/** The activation of a function; the first one holds the top-level definitions. */
export interface MemoryFrame {
  name: string;
  /** Line being executed, or of the call in progress. */
  line?: number;
  variables: MemoryVariable[];
}

export type MemoryBlockKind = 'cons' | 'tuple' | 'record' | 'constructor' | 'ref' | 'array' | 'closure' | 'hashtbl';

/** A value allocated on the heap, reachable from a variable. */
export interface MemoryBlock {
  id: number;
  kind: MemoryBlockKind;
  label: string;
  fields: { name?: string; slot: MemorySlot }[];
  /** Fields left out because the block is large. */
  omitted?: number;
}

export interface MemoryState {
  frames: MemoryFrame[];
  /** Frames between the first and the others that are not listed, in a deep recursion. */
  omittedFrames: number;
  blocks: MemoryBlock[];
  /** Whether some reachable blocks are not listed. */
  truncated: boolean;
  /** Top-level values, printed as the toplevel does. */
  environment: VariableInfo[];
  typeDefinitions: { name: string; definition: string }[];
}

/** A message attached to a span of the source. Lines and columns are 1-based; the end is exclusive. */
export interface Diagnostic {
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  message: string;
}

export interface ExecutionResult {
  output: string;
  values: { name: string; type: string; value: string }[];
  errors: Diagnostic[];
  /** Compiler warnings, such as a non-exhaustive pattern matching. */
  warnings?: Diagnostic[];
  memoryState: MemoryState;
  executionTimeMs: number;
  /** Where the code actually ran: native OCaml on the server, or the in-browser interpreter. */
  source?: 'server' | 'browser';
}

/** The program stopped at one of its steps, in the step-by-step mode. */
export interface DebugState {
  /** Position in the execution, from 0 to `total`, where the program is over. */
  index: number;
  total: number;
  /** The program goes on after the last step that can be shown. */
  truncated: boolean;
  /** What is about to run, or null once the program is over. */
  step: {
    kind: 'call' | 'return' | 'expression';
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
    /** The function called or returning, and what it received or returned. */
    description?: string;
  } | null;
  depth: number;
  output: string;
  error?: Diagnostic;
  memory: MemoryState;
  /** Blocks created and slots modified by the previous step: `block:3`, `block:3:0`, `frame:1:x`. */
  changes: string[];
}

export type DebugMove =
  | { to: number }
  /** Runs to the next step that is not inside a call made by the current one. */
  | { over: true }
  /** Runs until the current function returns. */
  | { out: true };

// ── UI Types ────────────────────────────────────────────────────────────────
export type PanelLayout = 'default' | 'editor-only' | 'split-horizontal' | 'split-vertical';
export type Theme = 'dark' | 'light';

export interface EditorTab {
  filename: string;
  isModified: boolean;
}

export interface Notification {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  message: string;
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
}

// ── Learn OCaml Types ────────────────────────────────────────────────────────
export interface LearnOcamlConnection {
  serverUrl: string;
  token: string;
  nickname?: string;
  serverVersion?: string;
}

export interface LearnOcamlExerciseMeta {
  id: string;
  title: string;
  short_description?: string;
  stars?: number;  // difficulty 0-4
  kind?: string;
  author?: string;
}

export interface LearnOcamlExerciseIndex {
  groups: LearnOcamlExerciseGroup[];
  exercises: LearnOcamlExerciseIndexEntry[];
}

export interface LearnOcamlExerciseGroup {
  title: string;
  children: (LearnOcamlExerciseGroup | LearnOcamlExerciseIndexEntry)[];
}

export interface LearnOcamlExerciseIndexEntry {
  id: string;
  title: string;
  short_description?: string;
  stars?: number;
  kind?: string;
  grade?: number | null;  // 0-100 or null if not attempted
}

export interface LearnOcamlExercise {
  id: string;
  pathId: string;
  title: string;
  description: string;  // HTML description
  prelude: string;       // prelude.ml content
  template: string;      // template.ml (starting code)
  solution?: string;
  test?: string;         // test.ml (grading code)
  max_score?: number;
}

export interface LearnOcamlGradeResult {
  grade: number | null; // 0-100 or null if grading unavailable
  max_grade: number;    // typically 100
  report: LearnOcamlReportItem[];
  message?: string;     // informational message (e.g. grading unavailable)
}

export interface LearnOcamlReportItem {
  section: string;
  status: 'success' | 'failure' | 'warning' | 'info';
  message: string;
  details?: string;
  points?: number;
}

export interface LearnOcamlSaveState {
  nickname?: string;
  all_exercise_states: Record<string, LearnOcamlExerciseState>;
  all_exercise_toplevel_histories?: Record<string, any>;
  all_toplevel_histories?: Record<string, any>;
}

export interface LearnOcamlExerciseState {
  solution: string;
  grade?: number | null;
  report?: any;
  mtime?: number;
}
