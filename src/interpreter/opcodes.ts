// ══════════════════════════════════════════════════════════════════════════════
// The instruction set of the virtual machine.
//
// It is a stack machine in the spirit of OCaml's own bytecode (the ZINC
// machine): arguments are pushed right to left, a local variable is the stack
// position where its value was left, and closures copy the variables they use.
// Operands follow the opcode in the same array.
//
// These are plain constants, used as `Op.Call` through a namespace import, so
// that the bundler writes their values into the interpreter loop.
// ══════════════════════════════════════════════════════════════════════════════

// Variables and constants
export const Const = 0;           // constant           push a constant
export const Local = 1;           // slot               push the local variable at `slot`
export const LocalCell = 2;       // slot               the same, for a variable bound by `let rec`
export const Captured = 3;        // index              push a variable captured by the closure
export const CapturedCell = 4;    // index
export const Global = 5;          // index              push a top-level value
export const SetGlobal = 6;       // index              pop into a top-level value
export const NewCell = 7;         //                    push an empty cell for `let rec`
export const SetCell = 8;         // slot               pop into the cell at `slot`
export const Closure = 9;         // code               push a closure over the current variables

// Calls
export const Call = 10;           // argc               pop a function and `argc` arguments, call it
export const TailCall = 11;       // argc               the same, reusing the current frame
export const Return = 12;         //                    leave the frame with the value on top

// Control
export const Jump = 13;           // address
export const Loop = 14;           // address            backward jump, counted against the time limit
export const JumpIfFalse = 15;    // address            pop a boolean
export const JumpIfFalseKeep = 16; // address           `&&`: keep the boolean when jumping, else pop it
export const JumpIfTrueKeep = 17; // address         `||`
export const Pop = 18;            // count
export const Slide = 19;          // count              remove `count` values under the top one

// Pattern matching
export const Match = 20;          // pattern, address   bind the variables of the top value, or jump
export const Bind = 21;           // pattern            the same, raising Match_failure
export const MatchFailure = 22;   //

// Exceptions
export const PushHandler = 23;    // address
export const PopHandler = 24;     //
export const Reraise = 25;        //                    raise the exception on top again

// Data
export const Cons = 26;           //                    tail, head -> list
export const Tuple = 27;          // count
export const Array = 28;          // count
export const Constructor = 29;    // name
export const Record = 30;         // record shape
export const Field = 31;          // name
export const SetField = 32;       // name
export const Index = 33;          // 0: array, 1: string
export const SetIndex = 34;       //
export const Deref = 35;          //                    !r
export const Negate = 36;         //
export const Binary = 37;         // operator           right, left -> result

// Loops
export const ForTest = 38;        // slot, up, address  leave the loop when the counter passed its bound
export const ForNext = 39;        // slot, step

// Others
export const Assert = 40;         //
export const Fail = 41;           // name               stop with an error message
export const Step = 42;           // step point         a place where the debugger can stop
