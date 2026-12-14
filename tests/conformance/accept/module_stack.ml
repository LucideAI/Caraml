module Stack = struct
  type 'a t = 'a list
  exception Empty
  let empty = []
  let push x s = x :: s
  let pop = function [] -> raise Empty | x :: s -> (x, s)
  let is_empty s = s = []
end
let s = Stack.push 3 (Stack.push 2 (Stack.push 1 Stack.empty))
let (top, rest) = Stack.pop s
let () = print_int top; print_newline ()
let () = print_endline (string_of_bool (Stack.is_empty rest))
let () = print_endline (try let _ = Stack.pop Stack.empty in "no" with Stack.Empty -> "empty")
