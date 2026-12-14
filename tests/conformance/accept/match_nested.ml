let f x y = match x with
  | 0 -> (match y with 0 -> "a" | _ -> "b")
  | _ -> "c"
let () = print_string (f 0 0); print_string (f 0 1); print_endline (f 1 0)
let g x y = match x with
  | 0 -> begin match y with 0 -> "a" | _ -> "b" end
  | _ -> "c"
let () = print_endline (g 0 5)
let h = function
  | Some (Some x) -> x
  | Some None -> -1
  | None -> -2
let () = print_int (h (Some (Some 3))); print_int (h (Some None)); print_int (h None); print_newline ()
let first_two = function a :: b :: _ -> a + b | [a] -> a | [] -> 0
let () = print_int (first_two [4; 5; 6]); print_newline ()
