(* simple comment *)
let x = 1 (* trailing *) + (* inline *) 2
(* nested (* comment *) still comment *)
(* a comment with a "string containing *) inside" *)
let () = print_int x; print_newline ()
(** doc comment *)
let y = (* *) 5
let () = print_int y; print_newline ()
